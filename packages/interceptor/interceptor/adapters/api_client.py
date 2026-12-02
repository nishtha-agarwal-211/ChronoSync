from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any

from interceptor.models.step import StepCommit
from interceptor.views.commit_view import CommitResponse, parse_commit_response, render_commit_body
from interceptor.views.fork_view import ForkRequest, ForkResponse, parse_fork_response, render_fork_body


class ApiError(Exception):
    def __init__(self, status: int, body: str) -> None:
        super().__init__(f"API {status}: {body}")
        self.status = status
        self.body = body


class ApiClient:
    """CommitSink + ForkClient + StateLoader. Uses urllib so httpx patches never see it."""

    def __init__(self, base_url: str = "http://localhost:8000", timeout: float = 30.0) -> None:
        self._base = base_url.rstrip("/")
        self._timeout = timeout

    def _request(self, method: str, path: str, body: str | None = None) -> Any:
        req = urllib.request.Request(
            self._base + path,
            data=body.encode("utf-8") if body is not None else None,
            method=method,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=self._timeout) as resp:
                return json.loads(resp.read())
        except urllib.error.HTTPError as e:
            raise ApiError(e.code, e.read().decode("utf-8", "replace")) from e

    def commit(self, step: StepCommit) -> CommitResponse:
        return parse_commit_response(self._request("POST", "/api/steps/commit", render_commit_body(step)))

    def fork(self, req: ForkRequest) -> ForkResponse:
        return parse_fork_response(self._request("POST", "/api/branches/fork", render_fork_body(req)))

    def load_state(self, branch_id: str, tick: int) -> dict[str, Any]:
        return self._request("GET", f"/api/branches/{branch_id}/state/{tick}")

    # bootstrap helpers
    def create_agent(self, model_name: str) -> str:
        return self._request("POST", "/api/agents", json.dumps({"model_name": model_name}))["agent_id"]

    def create_branch(self, name: str, seed: int) -> str:
        return self._request("POST", "/api/branches", json.dumps({"name": name, "locked_prng_seed": seed}))["branch_id"]
