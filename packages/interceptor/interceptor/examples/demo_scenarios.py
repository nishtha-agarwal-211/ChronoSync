from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any

from interceptor.controllers.fork_controller import ForkController
from interceptor.controllers.step_controller import ExecutionPaused
from interceptor.models.contract import ChangeContract
from interceptor.runtime import ChronoSyncSession, InMemoryCommitSink
from interceptor.views.fork_view import ForkRequest, ForkResponse


class _OfflineForkBackend:
    """In-memory ForkClient + StateLoader twin for offline demo execution."""

    def __init__(self, sink: InMemoryCommitSink) -> None:
        self._sink = sink
        self._branches: dict[str, dict[int, dict[str, Any]]] = {}

    def register_branch(self, branch_id: str) -> None:
        self._branches[branch_id] = {
            s.lamport_tick: dict(s.state_blob)
            for s in self._sink.steps
            if s.branch_id == branch_id
        }

    def fork(self, req: ForkRequest) -> ForkResponse:
        parent = self._branches[req.parent_branch_id]
        new_id = f"{req.parent_branch_id}-fork-{req.fork_lamport_tick}"
        self._branches[new_id] = {
            t: dict(blob) for t, blob in parent.items() if t < req.fork_lamport_tick
        }
        return ForkResponse(
            new_branch_id=new_id,
            cached_steps_copied=len(self._branches[new_id]),
            replay_token_cost=0.0,
        )

    def load_state(self, branch_id: str, tick: int) -> dict[str, Any]:
        return self._branches[branch_id][tick]


def run_failing_12_step_and_fork_demo() -> dict[str, Any]:
    """Scenario 1: 12-step agent fails at Step 10, forks at K=10, resumes at $0 prefix cost."""
    with tempfile.TemporaryDirectory() as tmp:
        sink = InMemoryCommitSink()
        with ChronoSyncSession(
            branch_id="main",
            agent_id="planner-agent",
            workspace_root=tmp,
            seed=42,
            sink=sink,
        ) as session:
            for step_num in range(1, 13):
                failed = step_num == 10
                session.call_log.record_call(tick=step_num, model="gpt-4o-mini", cached=False)
                session.commit_step(
                    prompt_input=f"Step {step_num} instruction",
                    llm_output="ERR_BAD_TOOL_ARGS" if failed else f"Step {step_num} complete",
                    state_blob={
                        "step": step_num,
                        "status": "failed" if failed else "ok",
                        "context": f"state_at_{step_num}",
                    },
                    token_cost=0.002,
                )

        backend = _OfflineForkBackend(sink)
        backend.register_branch("main")

        fork_sink = InMemoryCommitSink()
        with ChronoSyncSession(
            branch_id="main-fork-10",
            agent_id="planner-agent",
            workspace_root=tmp,
            seed=42,
            sink=fork_sink,
        ) as fork_session:
            class _DemoRuntime:
                def __init__(self) -> None:
                    self.hydrated: dict[str, Any] = {}

                def hydrate(self, state: dict[str, Any]) -> None:
                    self.hydrated = dict(state)

                def resume(self, branch_id: str, from_tick: int, edited_prompt: str | None) -> None:
                    fork_session.call_log.set_replay_cutoff(from_tick)
                    fork_session.clock._value = from_tick - 1  # hydrate at K-1
                    for tick in range(from_tick, 13):
                        fork_session.call_log.record_call(
                            tick=tick, model="gpt-4o-mini", cached=False
                        )
                        prompt = edited_prompt if tick == from_tick and edited_prompt else f"Step {tick}"
                        fork_session.commit_step(
                            prompt_input=prompt,
                            llm_output=f"Fixed step {tick}",
                            state_blob={**self.hydrated, "step": tick, "status": "ok"},
                            token_cost=0.002,
                        )

            ctrl = ForkController(backend, backend, _DemoRuntime(), fork_session.call_log)
            res = ctrl.fork_and_resume(
                parent_branch_id="main",
                k=10,
                locked_seed=42,
                edited_prompt="Use valid JSON schema for broker tool",
            )
            ctrl.verify_cached_prefix(10)

        return {
            "main_steps": len(sink.steps),
            "fork_branch_id": res.new_branch_id,
            "cached_steps_copied": res.cached_steps_copied,
            "resumed_live_steps": len(fork_sink.steps),
            "live_calls_before_k": fork_session.call_log.live_calls_before(10),
        }


def run_bloat_coding_agent_demo() -> dict[str, Any]:
    """Scenario 2: Bloat-prone coding agent blocked before touching physical disk."""
    with tempfile.TemporaryDirectory() as tmp:
        workspace = Path(tmp)
        sink = InMemoryCommitSink()
        contract = ChangeContract(max_allowed_files=0, max_net_loc=15, max_dead_nodes=0)
        paused_exc: ExecutionPaused | None = None

        with ChronoSyncSession(
            branch_id="coding-main",
            agent_id="coder-agent",
            workspace_root=workspace,
            seed=7,
            contract=contract,
            sink=sink,
        ) as session:
            # Agent attempts to write an unauthorized helper file + dead code
            with open(workspace / "unrequested_helper.py", "w") as f:
                f.write("def dead_helper():\n    return 1\n")

            proposed = "def dead_helper():\n    return 1\n\ndef used():\n    return 2\n"
            try:
                session.commit_step(
                    prompt_input="Fix bug in existing module",
                    llm_output="Created helper file and dead_helper()",
                    state_blob={"vfs": session.overlay.snapshot_upper()},
                    token_cost=0.004,
                    proposed_code=proposed,
                )
            except ExecutionPaused as exc:
                paused_exc = exc

        disk_files = list(workspace.iterdir())
        return {
            "paused": paused_exc is not None,
            "violations": paused_exc.result.violations if paused_exc else [],
            "gate_passed_in_commit": sink.steps[0].ast_metrics.gate_passed,
            "files_on_physical_disk": [p.name for p in disk_files],
        }


if __name__ == "__main__":
    print("Scenario 1 (12-step + fork):", run_failing_12_step_and_fork_demo())
    print("Scenario 2 (bloat guardrail):", run_bloat_coding_agent_demo())
