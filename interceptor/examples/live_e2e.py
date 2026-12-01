from __future__ import annotations

import argparse
import datetime
import json
import random
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any

import httpx

from interceptor.adapters.api_client import ApiClient
from interceptor.controllers.step_controller import ExecutionPaused
from interceptor.models.contract import ChangeContract
from interceptor.runtime import ChronoSyncSession


def _http_json(url: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8") if payload is not None else None,
        method="POST" if payload is not None else "GET",
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=15.0) as resp:
        return json.loads(resp.read())


def run_live_e2e(api_base_url: str = "http://localhost:8000") -> dict[str, Any]:
    """Run a full Python interceptor -> Express/Prisma/Postgres -> Timeline/Diff E2E flow."""
    api = ApiClient(base_url=api_base_url)
    agent_id = api.create_agent("gpt-4o-mini")
    branch_id = api.create_branch(f"e2e-main-{int(time.time() * 1000)}", seed=1337)

    outbound_requests: list[int] = []

    def mock_llm_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        outbound_requests.append(int(body["step"]))
        return httpx.Response(
            200,
            json={"answer": f"ok-step-{body['step']}", "prompt": body["prompt"]},
        )

    with tempfile.TemporaryDirectory() as tmp:
        workspace = Path(tmp)
        contract = ChangeContract(max_allowed_files=0, max_net_loc=50, max_dead_nodes=0)

        with (
            httpx.Client(
                base_url="https://mock-tool.local",
                transport=httpx.MockTransport(mock_llm_handler),
            ) as http_client,
            ChronoSyncSession(
                branch_id=branch_id,
                agent_id=agent_id,
                workspace_root=workspace,
                seed=1337,
                contract=contract,
                sink=api,
                patch_fs_reads=False,
            ) as session,
        ):
            for step_num in range(1, 5):
                resp = http_client.post(
                    "/v1/execute",
                    json={"step": step_num, "prompt": f"Step {step_num}"},
                )
                session.call_log.record_call(tick=step_num, model="gpt-4o-mini", cached=False)
                session.commit_step(
                    prompt_input=f"Step {step_num}",
                    llm_output=resp.json()["answer"],
                    state_blob={
                        "step": step_num,
                        "branch": "main",
                        "ts": time.time(),
                        "now": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        "rand": random.randint(0, 100000),
                    },
                    token_cost=0.002,
                )

            # Step 5: coding agent writes unauthorized file + dead function -> blocked & gate_passed=False
            with open(workspace / "unrequested_helper.py", "w", encoding="utf-8") as f:
                f.write("def dead_helper():\n    return 1\n")

            paused_exc: ExecutionPaused | None = None
            session.call_log.record_call(tick=5, model="gpt-4o-mini", cached=False)
            try:
                session.commit_step(
                    prompt_input="Add feature",
                    llm_output="Created unrequested_helper.py with dead_helper()",
                    state_blob={"step": 5, "branch": "main", "bloat": True},
                    token_cost=0.005,
                    proposed_code="def dead_helper():\n    return 1\n",
                )
            except ExecutionPaused as exc:
                paused_exc = exc

            assert paused_exc is not None, "Expected ExecutionPaused on guardrail violation"
            assert list(workspace.iterdir()) == [], "VFS leaked write to physical disk!"

            # Discard the blocked step's speculative writes in RAM before forking cleanly.
            session.overlay.rollback()
            outbound_requests.clear()

            class _LiveResumeRuntime:
                def __init__(self) -> None:
                    self.hydrated_state: dict[str, Any] = {}

                def hydrate(self, state: dict[str, Any]) -> None:
                    self.hydrated_state = dict(state)

                def resume(self, new_branch_id: str, from_tick: int, edited_prompt: str | None) -> None:
                    child_ctrl = session.step_controller_for_branch(new_branch_id)
                    for tick in range(from_tick, 7):
                        prompt = edited_prompt if tick == from_tick and edited_prompt else f"Step {tick}"
                        resp = http_client.post("/v1/execute", json={"step": tick, "prompt": prompt})
                        session.call_log.record_call(tick=tick, model="gpt-4o-mini", cached=False)
                        child_ctrl.handle_event(
                            prompt_input=prompt,
                            llm_output=resp.json()["answer"],
                            state_blob={
                                **self.hydrated_state,
                                "step": tick,
                                "branch": new_branch_id,
                                "bloat": False,
                            },
                            token_cost=0.002,
                            proposed_code="def main():\n    return 42\n",
                        )

            fork_result = session.fork_and_resume(
                k=5,
                runtime=_LiveResumeRuntime(),
                edited_prompt="Patch inline without creating new files or dead code",
            )

    assert fork_result.cached_steps_copied == 4
    assert fork_result.live_from_tick == 5
    assert outbound_requests == [5, 6], f"Expected zero cached-prefix HTTP calls, got {outbound_requests}"

    base = api_base_url.rstrip("/")
    main_timeline = _http_json(f"{base}/api/branches/{branch_id}/timeline")
    fork_timeline = _http_json(f"{base}/api/branches/{fork_result.new_branch_id}/timeline")

    main_t5 = next(n for n in main_timeline["nodes"] if n["lamport_tick"] == 5)
    assert main_t5["gate_passed"] is False
    assert main_timeline["snapshots_by_tick"]["5"]["prompt_input"] == "Add feature"
    assert main_timeline["snapshots_by_tick"]["5"]["memory_blob_json"]["bloat"] is True

    fork_nodes = fork_timeline["nodes"]
    assert [n["lamport_tick"] for n in fork_nodes] == [1, 2, 3, 4, 5, 6]
    assert all(n["is_cached_cow"] is True for n in fork_nodes if n["lamport_tick"] < 5)
    assert all(n["is_cached_cow"] is False and n["gate_passed"] is True for n in fork_nodes if n["lamport_tick"] >= 5)

    fork_t5_hash = fork_timeline["snapshots_by_tick"]["5"]["state_hash"]
    diff = _http_json(
        f"{base}/api/diffs/compare",
        {"left_state_hash": main_t5["state_hash"], "right_state_hash": fork_t5_hash},
    )
    assert diff["diff_id"], "Expected persisted diff_id"
    assert isinstance(diff["vector_cosine_distance"], float)
    assert 0.0 <= diff["vector_cosine_distance"] <= 1.0
    assert any(p["path"] == "/bloat" and p["new_value"] is False for p in diff["rfc6902_patches"])

    return {
        "agent_id": agent_id,
        "main_branch_id": branch_id,
        "fork_branch_id": fork_result.new_branch_id,
        "cached_steps_copied": fork_result.cached_steps_copied,
        "outbound_steps_after_fork": outbound_requests,
        "diff_id": diff["diff_id"],
        "vector_cosine_distance": diff["vector_cosine_distance"],
        "patch_count": len(diff["rfc6902_patches"]),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run ChronoSync live E2E verification.")
    parser.add_argument("--api-url", default="http://localhost:8000", help="Express API base URL")
    args = parser.parse_args()
    summary = run_live_e2e(api_base_url=args.api_url)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
