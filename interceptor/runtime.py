from __future__ import annotations

from pathlib import Path
from typing import Any, Callable

from interceptor.adapters.api_client import ApiClient
from interceptor.adapters.embeddings import build_embedder
from interceptor.adapters.frameworks.crewai_hook import ChronoSyncCrewAIHook
from interceptor.adapters.frameworks.langgraph_hook import ChronoSyncLangGraphCallback
from interceptor.adapters.io_interceptors import (
    IORecorder,
    TrackedLLMCallLog,
    install_fs_read,
    install_http,
)
from interceptor.adapters.patches import (
    install_datetime_patch,
    install_fs_write_guard,
    install_seed,
    install_time_patch,
)
from interceptor.adapters.vfs import CowVfsOverlay
from interceptor.config import Mode, load_config
from interceptor.controllers.fork_controller import ForkController, ForkResult
from interceptor.controllers.guardrail_controller import GuardrailController
from interceptor.controllers.ports import AgentRuntime, CommitSink, Embedder, ForkClient, StateLoader
from interceptor.controllers.replay_controller import ReplayController
from interceptor.controllers.step_controller import StepController
from interceptor.models.clock import LamportClock
from interceptor.models.contract import ChangeContract
from interceptor.models.seed import LockedSeed
from interceptor.models.step import StepCommit
from interceptor.models.trace import Trace
from interceptor.services.ast_analyzer import AstAnalyzer
from interceptor.services.hasher import state_hash
from interceptor.views.commit_view import CommitResponse


class InMemoryCommitSink:
    """Offline CommitSink that computes deterministic state hashes in memory."""

    def __init__(self) -> None:
        self.steps: list[StepCommit] = []
        self._seen_hashes: set[str] = set()
        self._cumulative_cost: float = 0.0

    def commit(self, step: StepCommit) -> CommitResponse:
        digest = state_hash(step.state_blob)
        self._seen_hashes.add(digest)
        self._cumulative_cost += step.token_cost
        self.steps.append(step)
        return CommitResponse(
            node_id=f"node-{step.branch_id}-{step.lamport_tick}",
            state_hash=digest,
            gate_passed=step.ast_metrics.gate_passed,
            cumulative_cost=round(self._cumulative_cost, 6),
        )


class ChronoSyncSession:
    """Wires clock, seed, I/O interception, VFS jail, AST gate, and step commits."""

    def __init__(
        self,
        branch_id: str,
        agent_id: str,
        workspace_root: str | Path,
        mode: Mode = Mode.RECORD,
        seed: int | None = None,
        contract: ChangeContract | None = None,
        sink: CommitSink | None = None,
        embedder: Embedder | None = None,
        replay_trace: Trace | None = None,
        api_base_url: str = "http://localhost:8000",
        start_tick: int = 0,
        block_outside_fs: bool = True,
        block_on_vfs_exceed: bool = False,
        patch_http: bool = True,
        patch_fs_reads: bool = True,
        offline: bool = False,
    ) -> None:
        self.branch_id = branch_id
        self.agent_id = agent_id
        self.mode = mode
        self.clock = LamportClock(start=start_tick)
        if seed is not None:
            self.seed = LockedSeed(seed)
        else:
            env_seed = load_config().locked_seed
            self.seed = LockedSeed(env_seed) if env_seed is not None else LockedSeed.generate()
        self.contract = contract or ChangeContract()
        self.overlay = CowVfsOverlay(
            root=workspace_root,
            max_allowed_files=self.contract.max_allowed_files,
            block_on_exceed=block_on_vfs_exceed,
        )
        self.replay = ReplayController(replay_trace) if replay_trace is not None else None
        self.recorder = IORecorder(
            mode=mode,
            tick_provider=lambda: self.clock.value + 1,
            replay=self.replay,
        )
        self.call_log = TrackedLLMCallLog()
        self.embedder = embedder or build_embedder()
        self.sink: CommitSink = sink or (
            InMemoryCommitSink() if offline else ApiClient(base_url=api_base_url)
        )
        self.guardrails = GuardrailController(
            contract=self.contract,
            analyzer=AstAnalyzer(),
            jail=self.overlay,
        )
        self.step_controller = StepController(
            branch_id=self.branch_id,
            agent_id=self.agent_id,
            clock=self.clock,
            sink=self.sink,
            embedder=self.embedder,
            io=self.recorder,
            guardrails=self.guardrails,
        )
        self._block_outside_fs = block_outside_fs
        self._patch_http = patch_http
        self._patch_fs_reads = patch_fs_reads
        self._uninstallers: list[Callable[[], None]] = []

    def __enter__(self) -> "ChronoSyncSession":
        self._uninstallers = [
            install_time_patch(self.clock),
            install_datetime_patch(self.clock),
            install_seed(self.seed),
            install_fs_write_guard(self.overlay, block_outside=self._block_outside_fs),
        ]
        if self._patch_fs_reads:
            self._uninstallers.append(
                install_fs_read(self.recorder, [self.overlay.root])
            )
        if self._patch_http:
            self._uninstallers.append(install_http(self.recorder))
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        for fn in reversed(self._uninstallers):
            fn()
        self._uninstallers.clear()

    def step_controller_for_branch(self, branch_id: str) -> StepController:
        """Create a StepController targeting a forked child branch on the same session."""
        if branch_id == self.branch_id:
            return self.step_controller
        return StepController(
            branch_id=branch_id,
            agent_id=self.agent_id,
            clock=self.clock,
            sink=self.sink,
            embedder=self.embedder,
            io=self.recorder,
            guardrails=self.guardrails,
        )

    def langgraph_callback(
        self, commit_on: str = "node", branch_id: str | None = None
    ) -> ChronoSyncLangGraphCallback:
        ctrl = self.step_controller_for_branch(branch_id or self.branch_id)
        return ChronoSyncLangGraphCallback(
            step_controller=ctrl,
            clock=self.clock,
            seed=self.seed,
            call_log=self.call_log,
            overlay=self.overlay,
            commit_on=commit_on,
        )

    def crewai_hook(self, branch_id: str | None = None) -> ChronoSyncCrewAIHook:
        ctrl = self.step_controller_for_branch(branch_id or self.branch_id)
        return ChronoSyncCrewAIHook(
            step_controller=ctrl,
            clock=self.clock,
            seed=self.seed,
            call_log=self.call_log,
            overlay=self.overlay,
        )

    def commit_step(
        self,
        prompt_input: str,
        llm_output: str,
        state_blob: dict[str, Any],
        token_cost: float = 0.0,
        proposed_code: str | None = None,
        previous_code: str | None = None,
    ) -> CommitResponse:
        try:
            return self.step_controller.handle_event(
                prompt_input=prompt_input,
                llm_output=llm_output,
                state_blob=state_blob,
                token_cost=token_cost,
                proposed_code=proposed_code,
                previous_code=previous_code,
            )
        finally:
            self.overlay.reset_step()

    def fork_and_resume(
        self,
        k: int,
        runtime: AgentRuntime,
        edited_prompt: str | None = None,
        edited_state: dict[str, Any] | None = None,
        fork_client: ForkClient | None = None,
        state_loader: StateLoader | None = None,
    ) -> ForkResult:
        """Fork the active branch at Step K, hydrate K-1, and resume live execution."""
        client: ForkClient
        loader: StateLoader
        if fork_client is not None and state_loader is not None:
            client, loader = fork_client, state_loader
        elif isinstance(self.sink, ApiClient):
            client = fork_client or self.sink
            loader = state_loader or self.sink
        else:
            raise TypeError(
                "fork_and_resume() requires ApiClient sink or explicit fork_client/state_loader"
            )
        self.clock.seek(max(0, k - 1))
        self.call_log.reset()
        self.call_log.set_replay_cutoff(k)
        controller = ForkController(
            client=client,
            loader=loader,
            runtime=runtime,
            call_log=self.call_log,
        )
        result = controller.fork_and_resume(
            parent_branch_id=self.branch_id,
            k=k,
            locked_seed=self.seed.value,
            edited_prompt=edited_prompt,
            edited_state=edited_state,
        )
        controller.verify_cached_prefix(k)
        return result

    def to_trace(self) -> Trace:
        if not isinstance(self.sink, InMemoryCommitSink):
            raise TypeError("to_trace() requires InMemoryCommitSink (offline=True)")
        return Trace(locked_seed=self.seed.value, steps=list(self.sink.steps))
