from __future__ import annotations

from typing import Any, Callable

from interceptor.adapters.io_interceptors.llm_call_log import TrackedLLMCallLog
from interceptor.adapters.patches.random_patch import llm_sampling_params
from interceptor.adapters.vfs.cow_overlay import CowVfsOverlay
from interceptor.controllers.step_controller import StepController
from interceptor.models.clock import LamportClock
from interceptor.models.seed import LockedSeed


def _json_safe(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    if hasattr(value, "model_dump"):
        return _json_safe(value.model_dump())
    return str(value)


class ChronoSyncCrewAIHook:
    """CrewAI lifecycle hook for deterministic step commits and LLM call tracking."""

    def __init__(
        self,
        step_controller: StepController,
        clock: LamportClock,
        seed: LockedSeed | None = None,
        call_log: TrackedLLMCallLog | None = None,
        overlay: CowVfsOverlay | None = None,
    ) -> None:
        self._steps = step_controller
        self._clock = clock
        self._seed = seed
        self._call_log = call_log
        self._overlay = overlay
        self._last_prompt: str = ""
        self._last_output: str = ""
        self._last_cost: float = 0.0
        self.committed_responses: list[Any] = []

    def before_llm_call(self, params: dict[str, Any] | None = None, model: str = "") -> dict[str, Any]:
        """Inject locked seed/temperature and enforce replay cutoff before LLM calls."""
        merged = dict(params or {})
        if self._seed is not None:
            merged.update(llm_sampling_params(self._seed, float(merged.get("temperature", 0.0))))
        if self._call_log is not None:
            self._call_log.record_call(tick=self._clock.value + 1, model=model, cached=False)
        prompt = merged.get("prompt") or merged.get("messages") or ""
        self._last_prompt = str(_json_safe(prompt))
        return merged

    def after_llm_call(self, output: str, token_cost: float = 0.0) -> None:
        self._last_output = str(output)
        self._last_cost = float(token_cost)

    def step_callback(self, step_output: Any) -> Any:
        """Compatible with ``Crew(..., step_callback=hook.step_callback)``."""
        proposed_code: str | None = None
        if isinstance(step_output, dict):
            prompt_input = str(step_output.get("prompt_input") or self._last_prompt or "crew_step")
            llm_output = str(step_output.get("llm_output") or step_output.get("output") or self._last_output or "")
            token_cost = float(step_output.get("token_cost", self._last_cost) or 0.0)
            raw_code = step_output.get("proposed_code") or step_output.get("code")
            if isinstance(raw_code, str) and raw_code.strip():
                proposed_code = raw_code
            state_blob: dict[str, Any] = _json_safe(step_output.get("state_blob") or step_output)
        else:
            prompt_input = self._last_prompt or str(getattr(step_output, "thought", "") or "crew_step")
            llm_output = str(
                getattr(step_output, "text", None)
                or getattr(step_output, "output", None)
                or getattr(step_output, "result", None)
                or self._last_output
                or step_output
            )
            token_cost = self._last_cost
            state_blob = {
                "step_type": type(step_output).__name__,
                "output": llm_output,
            }

        if self._overlay is not None:
            state_blob["vfs_upper"] = self._overlay.snapshot_upper()

        self._last_prompt = ""
        self._last_output = ""
        self._last_cost = 0.0

        resp = self._steps.handle_event(
            prompt_input=prompt_input,
            llm_output=llm_output,
            state_blob=state_blob,
            token_cost=token_cost,
            proposed_code=proposed_code,
        )
        self.committed_responses.append(resp)
        if self._overlay is not None:
            self._overlay.reset_step()
        return resp

    def task_callback(self, task_output: Any) -> Any:
        """Compatible with ``Crew(..., task_callback=hook.task_callback)``."""
        return self.step_callback(task_output)


class CrewAIAgentRuntime:
    """AgentRuntime adapter for CrewAI crews/workflows (FR-2.3)."""

    def __init__(
        self,
        runner: Callable[[dict[str, Any], ChronoSyncCrewAIHook, int], Any],
        hook_factory: Callable[[str], ChronoSyncCrewAIHook],
        call_log: TrackedLLMCallLog | None = None,
        clock: LamportClock | None = None,
    ) -> None:
        self._runner = runner
        self._hook_factory = hook_factory
        self._call_log = call_log
        self._clock = clock
        self._hydrated_state: dict[str, Any] = {}
        self.last_result: Any = None

    def hydrate(self, state: dict[str, Any]) -> None:
        self._hydrated_state = dict(state)

    def resume(self, branch_id: str, from_tick: int, edited_prompt: str | None) -> Any:
        if self._call_log is not None:
            self._call_log.set_replay_cutoff(from_tick)
        if self._clock is not None and from_tick >= 1:
            self._clock.seek(from_tick - 1)

        state = dict(self._hydrated_state)
        if edited_prompt is not None:
            state["prompt"] = edited_prompt

        hook = self._hook_factory(branch_id)
        self.last_result = self._runner(state, hook, from_tick)
        return self.last_result
