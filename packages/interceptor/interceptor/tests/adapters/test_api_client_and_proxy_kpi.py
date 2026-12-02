from __future__ import annotations

import io
import json
import urllib.error
import urllib.request
from typing import Any, TypedDict

import httpx
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph

from interceptor.adapters.api_client import ApiClient, ApiError
from interceptor.adapters.frameworks.langgraph_hook import LangGraphAgentRuntime
from interceptor.runtime import ChronoSyncSession
from interceptor.services.hasher import state_hash


class _FakeHTTPResponse:
    def __init__(self, status: int, body: bytes) -> None:
        self.status = status
        self._buf = io.BytesIO(body)

    def read(self) -> bytes:
        return self._buf.read()

    def __enter__(self) -> "_FakeHTTPResponse":
        return self

    def __exit__(self, *args: Any) -> None:
        return None


class _InProcessChronoSyncBackend:
    """In-process HTTP handler speaking Person 2's API contract over urllib."""

    def __init__(self) -> None:
        self.agents: dict[str, dict[str, Any]] = {}
        self.branches: dict[str, dict[str, Any]] = {}
        self.snapshots: dict[str, dict[str, Any]] = {}
        self.steps_by_branch: dict[str, dict[int, dict[str, Any]]] = {}
        self.api_requests: list[tuple[str, str]] = []

    def handle_urlopen(self, req: urllib.request.Request, timeout: float = 30.0) -> _FakeHTTPResponse:
        method = req.get_method()
        path = req.selector
        self.api_requests.append((method, path))
        raw_body = req.data or b"{}"
        body = json.loads(raw_body.decode("utf-8"))

        status, resp_data = self._dispatch(method, path, body)
        payload = json.dumps(resp_data).encode("utf-8")
        if status >= 400:
            raise urllib.error.HTTPError(
                req.full_url, status, "error", {}, io.BytesIO(payload)
            )
        return _FakeHTTPResponse(status, payload)

    def _dispatch(self, method: str, path: str, body: dict[str, Any]) -> tuple[int, Any]:
        parts = path.strip("/").split("/")
        if method == "GET" and len(parts) == 5 and parts[:2] == ["api", "branches"] and parts[3] == "state":
            branch_id, tick = parts[2], int(parts[4])
            step = self.steps_by_branch.get(branch_id, {}).get(tick)
            if step is None:
                return 404, {"error": "no_step_at_tick"}
            return 200, step["state_blob"]

        if method == "POST" and path == "/api/agents":
            aid = f"agent-{len(self.agents) + 1}"
            self.agents[aid] = body
            return 201, {"agent_id": aid}

        if method == "POST" and path == "/api/branches":
            bid = f"branch-{len(self.branches) + 1}"
            self.branches[bid] = body
            self.steps_by_branch[bid] = {}
            return 201, {"branch_id": bid}

        if method == "POST" and path == "/api/steps/commit":
            bid = body["branch_id"]
            tick = int(body["lamport_tick"])
            digest = state_hash(body["state_blob"])
            self.snapshots.setdefault(digest, body["state_blob"])
            self.steps_by_branch.setdefault(bid, {})[tick] = body
            cum_cost = sum(
                float(s["token_cost"])
                for s in self.steps_by_branch[bid].values()
                if not s.get("is_cached_cow")
            )
            return 201, {
                "node_id": f"node-{bid}-{tick}",
                "state_hash": digest,
                "gate_passed": bool(body["ast_metrics"]["gate_passed"]),
                "cumulative_cost": round(cum_cost, 6),
            }

        if method == "POST" and path == "/api/branches/fork":
            parent_id = body["parent_branch_id"]
            k = int(body["fork_lamport_tick"])
            new_id = f"{parent_id}-fork-{k}"
            parent_steps = self.steps_by_branch[parent_id]
            copied = {
                t: {**s, "is_cached_cow": True}
                for t, s in parent_steps.items()
                if t < k
            }
            self.branches[new_id] = {**body, "parent_branch_id": parent_id}
            self.steps_by_branch[new_id] = copied
            return 201, {
                "new_branch_id": new_id,
                "cached_steps_copied": len(copied),
                "replay_token_cost": 0.0,
            }

        return 404, {"error": "not_found"}


class _WorkflowState(TypedDict, total=False):
    prompt: str
    outputs: list[str]


def test_api_client_and_zero_prefix_llm_network_calls_after_fork(tmp_path, monkeypatch):
    backend = _InProcessChronoSyncBackend()
    monkeypatch.setattr(urllib.request, "urlopen", backend.handle_urlopen)

    api = ApiClient(base_url="http://chronosync.local:8000")
    agent_id = api.create_agent("gpt-4o-mini")
    branch_id = api.create_branch("main", seed=1337)

    llm_wire_requests: list[dict[str, Any]] = []

    def llm_proxy_handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode("utf-8"))
        llm_wire_requests.append(payload)
        step_name = payload.get("step", "unknown")
        prompt = payload.get("prompt", "")
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": f"{step_name}:{prompt}"}}],
                "token_cost": 0.01,
            },
        )

    with httpx.Client(
        base_url="https://llm-proxy.local",
        transport=httpx.MockTransport(llm_proxy_handler),
    ) as http_client:
        def make_node(step_name: str, step_num: int):
            def _node(state: _WorkflowState) -> _WorkflowState:
                r = http_client.post(
                    "/v1/chat/completions",
                    json={
                        "step": step_name,
                        "step_num": step_num,
                        "prompt": state.get("prompt", ""),
                    },
                )
                r.raise_for_status()
                content = r.json()["choices"][0]["message"]["content"]
                return {
                    "outputs": [*state.get("outputs", []), content],
                    "token_cost": r.json()["token_cost"],
                }

            return _node

        builder = StateGraph(_WorkflowState)
        builder.add_node("step_1", make_node("step_1", 1))
        builder.add_node("step_2", make_node("step_2", 2))
        builder.add_node("step_3", make_node("step_3", 3))
        builder.add_edge(START, "step_1")
        builder.add_edge("step_1", "step_2")
        builder.add_edge("step_2", "step_3")
        builder.add_edge("step_3", END)
        compiled = builder.compile(checkpointer=MemorySaver())

        with ChronoSyncSession(
            branch_id=branch_id,
            agent_id=agent_id,
            workspace_root=tmp_path,
            seed=1337,
            sink=api,
        ) as session:
            cb = session.langgraph_callback()
            compiled.invoke(
                {"prompt": "baseline", "outputs": []},
                config={"callbacks": [cb], "configurable": {"thread_id": branch_id}},
            )

            assert [req["step_num"] for req in llm_wire_requests] == [1, 2, 3]
            assert sorted(backend.steps_by_branch[branch_id].keys()) == [1, 2, 3]
            # ApiClient commits went via urllib without leaking into agent io_logs
            for tick in (1, 2, 3):
                io_logs = backend.steps_by_branch[branch_id][tick]["io_logs"]
                assert len(io_logs) == 1
                assert "/v1/chat/completions" in io_logs[0]["req_payload"]["url"]
                assert len(backend.steps_by_branch[branch_id][tick]["embedding"]) == 1536

            # Fork at K=3 (resume strictly from step_3 using K-1=2 state)
            llm_wire_requests.clear()
            runtime = LangGraphAgentRuntime(
                compiled_graph=compiled,
                callback_factory=lambda new_bid: session.langgraph_callback(branch_id=new_bid),
                call_log=session.call_log,
                clock=session.clock,
            )
            result = session.fork_and_resume(
                k=3,
                runtime=runtime,
                edited_prompt="fixed-step-3",
            )

    assert result.cached_steps_copied == 2
    assert result.live_from_tick == 3
    # Network proxy assertion: ZERO outbound HTTP LLM calls for cached steps 1 and 2!
    assert [req["step_num"] for req in llm_wire_requests] == [3]
    assert llm_wire_requests[0]["prompt"] == "fixed-step-3"
    fork_ticks = sorted(backend.steps_by_branch[result.new_branch_id].keys())
    assert fork_ticks == [1, 2, 3]

    # Verify ApiError is surfaced on 404 from state loader
    try:
        api.load_state(branch_id, 999)
        assert False, "expected ApiError"
    except ApiError as exc:
        assert exc.status == 404
