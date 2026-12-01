from __future__ import annotations

from typing import Any, Callable
from uuid import UUID

try:
    from langchain_core.callbacks import BaseCallbackHandler
except ImportError:  # pragma: no cover - fallback when langchain_core is absent
    class BaseCallbackHandler:  # type: ignore[no-redef]
        pass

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
    if hasattr(value, "content"):
        return {"type": type(value).__name__, "content": _json_safe(value.content)}
    return str(value)


def _extract_prompt_from_messages(messages: list[list[Any]]) -> str:
    parts: list[str] = []
    for batch in messages:
        for msg in batch:
            content = getattr(msg, "content", msg)
            parts.append(str(content))
    return "\n".join(parts)


def _extract_llm_text(response: Any) -> tuple[str, float]:
    text = ""
    cost = 0.0
    generations = getattr(response, "generations", None) or []
    if generations and generations[0]:
        first = generations[0][0]
        text = getattr(first, "text", None) or ""
        if not text:
            msg = getattr(first, "message", None)
            if msg is not None:
                text = str(getattr(msg, "content", ""))
    llm_output = getattr(response, "llm_output", None) or {}
    if isinstance(llm_output, dict):
        cost = float(llm_output.get("token_cost", 0.0) or 0.0)
    return text, cost


def _default_code_extractor(outputs: dict[str, Any]) -> str | None:
    for key in ("proposed_code", "code"):
        val = outputs.get(key)
        if isinstance(val, str) and val.strip():
            return val
    return None


class ChronoSyncLangGraphCallback(BaseCallbackHandler):
    """LangGraph / LangChain callback hook that commits each node/LLM step (FR-1.1..1.4)."""

    def __init__(
        self,
        step_controller: StepController,
        clock: LamportClock,
        seed: LockedSeed | None = None,
        call_log: TrackedLLMCallLog | None = None,
        overlay: CowVfsOverlay | None = None,
        code_extractor: Callable[[dict[str, Any]], str | None] | None = None,
        commit_on: str = "node",
    ) -> None:
        super().__init__()
        self._steps = step_controller
        self._clock = clock
        self._seed = seed
        self._call_log = call_log
        self._overlay = overlay
        self._code_extractor = code_extractor or _default_code_extractor
        self._commit_on = commit_on  # "node" | "llm"

        self._node_inputs: dict[UUID, dict[str, Any]] = {}
        self._node_names: dict[UUID, str] = {}
        self._llm_prompts: dict[UUID, str] = {}
        self._last_llm_prompt: str = ""
        self._last_llm_output: str = ""
        self._last_token_cost: float = 0.0
        self.committed_responses: list[Any] = []

    def on_llm_start(
        self,
        serialized: dict[str, Any],
        prompts: list[str],
        *,
        run_id: UUID,
        parent_run_id: UUID | None = None,
        tags: list[str] | None = None,
        metadata: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> None:
        prompt = "\n".join(prompts)
        self._llm_prompts[run_id] = prompt
        self._last_llm_prompt = prompt

        if self._seed is not None:
            inv_params = kwargs.get("invocation_params")
            if isinstance(inv_params, dict):
                inv_params.update(llm_sampling_params(self._seed))

        if self._call_log is not None:
            model = str((serialized or {}).get("name") or (serialized or {}).get("id") or "")
            self._call_log.record_call(tick=self._clock.value + 1, model=model, cached=False)

    def on_chat_model_start(
        self,
        serialized: dict[str, Any],
        messages: list[list[Any]],
        *,
        run_id: UUID,
        parent_run_id: UUID | None = None,
        tags: list[str] | None = None,
        metadata: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> None:
        prompt = _extract_prompt_from_messages(messages)
        self.on_llm_start(
            serialized,
            [prompt],
            run_id=run_id,
            parent_run_id=parent_run_id,
            tags=tags,
            metadata=metadata,
            **kwargs,
        )

    def on_llm_end(
        self,
        response: Any,
        *,
        run_id: UUID,
        parent_run_id: UUID | None = None,
        tags: list[str] | None = None,
        **kwargs: Any,
    ) -> None:
        prompt = self._llm_prompts.pop(run_id, self._last_llm_prompt)
        text, cost = _extract_llm_text(response)
        self._last_llm_output = text
        self._last_token_cost = cost

        if self._commit_on == "llm":
            state_blob: dict[str, Any] = {
                "prompt": prompt,
                "output": text,
                "lamport_tick_before": self._clock.value,
            }
            if self._overlay is not None:
                state_blob["vfs_upper"] = self._overlay.snapshot_upper()
            resp = self._steps.handle_event(
                prompt_input=prompt,
                llm_output=text,
                state_blob=state_blob,
                token_cost=cost,
            )
            self.committed_responses.append(resp)
            if self._overlay is not None:
                self._overlay.reset_step()

    def on_chain_start(
        self,
        serialized: dict[str, Any],
        inputs: dict[str, Any],
        *,
        run_id: UUID,
        parent_run_id: UUID | None = None,
        tags: list[str] | None = None,
        metadata: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> None:
        meta = metadata or {}
        node_name = meta.get("langgraph_node")
        if node_name is not None:
            self._node_names[run_id] = str(node_name)
            self._node_inputs[run_id] = dict(inputs) if isinstance(inputs, dict) else {"input": inputs}

    def on_chain_end(
        self,
        outputs: dict[str, Any],
        *,
        run_id: UUID,
        parent_run_id: UUID | None = None,
        **kwargs: Any,
    ) -> None:
        node_name = self._node_names.pop(run_id, None)
        inputs = self._node_inputs.pop(run_id, None)
        if self._commit_on != "node" or node_name is None:
            return

        out_dict = dict(outputs) if isinstance(outputs, dict) else {"output": outputs}
        prompt_input = self._last_llm_prompt or str(_json_safe(inputs.get("prompt") if inputs else node_name))
        llm_output = self._last_llm_output or str(_json_safe(out_dict.get("output") or out_dict))
        cost = float(out_dict.get("token_cost", self._last_token_cost) or 0.0)
        proposed_code = self._code_extractor(out_dict)

        state_blob: dict[str, Any] = {
            "node": node_name,
            "state": _json_safe(out_dict),
        }
        if self._overlay is not None:
            state_blob["vfs_upper"] = self._overlay.snapshot_upper()

        # Reset buffered LLM metrics after consuming them for this node commit.
        self._last_llm_prompt = ""
        self._last_llm_output = ""
        self._last_token_cost = 0.0

        resp = self._steps.handle_event(
            prompt_input=prompt_input,
            llm_output=llm_output,
            state_blob=state_blob,
            token_cost=cost,
            proposed_code=proposed_code,
        )
        self.committed_responses.append(resp)
        if self._overlay is not None:
            self._overlay.reset_step()


class LangGraphAgentRuntime:
    """AgentRuntime adapter for compiled LangGraph workflows (FR-2.3)."""

    def __init__(
        self,
        compiled_graph: Any,
        callback_factory: Callable[[str], ChronoSyncLangGraphCallback],
        call_log: TrackedLLMCallLog | None = None,
        apply_edit: Callable[[dict[str, Any], str], dict[str, Any]] | None = None,
        clock: LamportClock | None = None,
        resume_as_node: str | None = None,
        thread_id: str | None = None,
    ) -> None:
        self._graph = compiled_graph
        self._callback_factory = callback_factory
        self._call_log = call_log
        self._apply_edit = apply_edit
        self._clock = clock
        self._resume_as_node = resume_as_node
        self._thread_id = thread_id
        self._last_node: str | None = None
        self._hydrated_state: dict[str, Any] = {}
        self.last_result: Any = None

    def hydrate(self, state: dict[str, Any]) -> None:
        """Load the Step K-1 state snapshot before resuming."""
        if (
            isinstance(state, dict)
            and isinstance(state.get("node"), str)
            and isinstance(state.get("state"), dict)
        ):
            self._last_node = state["node"]
            self._hydrated_state = dict(state["state"])
        else:
            self._hydrated_state = dict(state)

    def resume(self, branch_id: str, from_tick: int, edited_prompt: str | None) -> Any:
        """Resume graph execution strictly from Step K with zero cached prefix LLM calls."""
        if self._call_log is not None:
            self._call_log.set_replay_cutoff(from_tick)
        if self._clock is not None and from_tick >= 1:
            self._clock.seek(from_tick - 1)

        state = dict(self._hydrated_state)
        if edited_prompt is not None:
            if self._apply_edit is not None:
                state = self._apply_edit(state, edited_prompt)
            else:
                state["prompt"] = edited_prompt

        callback = self._callback_factory(branch_id)
        config: dict[str, Any] = {"callbacks": [callback]}
        as_node = self._resume_as_node or self._last_node
        has_checkpointer = getattr(self._graph, "checkpointer", None) is not None

        if has_checkpointer and as_node:
            config["configurable"] = {"thread_id": self._thread_id or branch_id}
            self._graph.update_state(config, state, as_node=as_node)
            self.last_result = self._graph.invoke(None, config=config)
            return self.last_result

        if "next_node" in state and isinstance(state["next_node"], str):
            # Allow graphs that route based on resume point to jump directly to Step K.
            config.setdefault("metadata", {})["resume_from_tick"] = from_tick

        self.last_result = self._graph.invoke(state, config=config)
        return self.last_result
