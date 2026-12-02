from __future__ import annotations

import datetime
import random
import time
from pathlib import Path

import httpx
import pytest

from interceptor.config import Mode
from interceptor.controllers.ports import Embedder
from interceptor.controllers.step_controller import ExecutionPaused
from interceptor.examples.demo_scenarios import (
    run_bloat_coding_agent_demo,
    run_failing_12_step_and_fork_demo,
)
from interceptor.models.contract import ChangeContract
from interceptor.models.step import IOLog, StepCommit
from interceptor.models.trace import Trace
from interceptor.runtime import ChronoSyncSession, InMemoryCommitSink
from interceptor.services.embedder import CachedEmbedder, HashEmbedder
from interceptor.services.hasher import state_hash_sequence


def _run_10_step_replay(
    trace: Trace,
    workspace: Path,
    client: httpx.Client,
    embedder: Embedder,
) -> list[str]:
    sink = InMemoryCommitSink()
    with ChronoSyncSession(
        branch_id="replay-branch",
        agent_id="agent-1",
        workspace_root=workspace,
        mode=Mode.REPLAY,
        seed=trace.locked_seed,
        sink=sink,
        embedder=embedder,
        replay_trace=trace,
        patch_fs_reads=False,
    ) as session:
        for i in range(1, 11):
            resp = client.get(f"https://api.example.com/step/{i}")
            session.commit_step(
                prompt_input=f"prompt-{i}",
                llm_output=resp.text,
                state_blob={
                    "step": i,
                    "ts": time.time(),
                    "now": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    "rand": random.randint(0, 100000),
                    "body": resp.text,
                },
                token_cost=0.0,
            )
    return state_hash_sequence(sink.steps)


def test_1000_replays_produce_identical_state_hashes(tmp_path: Path):
    # Build a 10-step recorded trace with recorded HTTP responses
    recorded_steps = [
        StepCommit(
            branch_id="main",
            lamport_tick=i,
            agent_id="agent-1",
            prompt_input=f"prompt-{i}",
            llm_output=f"payload-{i}",
            state_blob={"step": i},
            embedding=[0.0] * 1536,
            io_logs=[
                IOLog(
                    io_seq_no=0,
                    kind="http",
                    req_payload={"method": "GET", "url": f"https://api.example.com/step/{i}"},
                    res_payload={"status": 200, "headers": {}, "body": f"payload-{i}"},
                )
            ],
        )
        for i in range(1, 11)
    ]
    trace = Trace(locked_seed=424242, steps=recorded_steps)
    embedder = CachedEmbedder(HashEmbedder())

    with httpx.Client() as client:
        baseline = _run_10_step_replay(trace, tmp_path, client, embedder)
        for _ in range(1000):
            assert _run_10_step_replay(trace, tmp_path, client, embedder) == baseline


def test_100_replays_of_10_step_trace_complete_fast_offline(tmp_path: Path):
    recorded_steps = [
        StepCommit(
            branch_id="main",
            lamport_tick=i,
            agent_id="agent-1",
            prompt_input=f"p{i}",
            llm_output=f"o{i}",
            state_blob={"step": i},
            embedding=[0.0] * 1536,
            io_logs=[
                IOLog(
                    io_seq_no=0,
                    kind="http",
                    req_payload={"method": "GET", "url": f"https://api.example.com/step/{i}"},
                    res_payload={"status": 200, "headers": {}, "body": f"o{i}"},
                )
            ],
        )
        for i in range(1, 11)
    ]
    trace = Trace(locked_seed=77, steps=recorded_steps)
    embedder = CachedEmbedder(HashEmbedder())

    with httpx.Client() as client:
        baseline = _run_10_step_replay(trace, tmp_path, client, embedder)
        t0 = time.perf_counter()
        for _ in range(100):
            assert _run_10_step_replay(trace, tmp_path, client, embedder) == baseline
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
    assert elapsed_ms < 500.0  # PRD local target < 200 ms; 500 ms avoids CI jitter


def test_bloat_and_unauthorized_file_100_percent_blocked_before_disk(tmp_path: Path):
    sink = InMemoryCommitSink()
    with ChronoSyncSession(
        branch_id="main",
        agent_id="coder",
        workspace_root=tmp_path,
        contract=ChangeContract(max_allowed_files=0, max_dead_nodes=0),
        sink=sink,
    ) as session:
        with open(tmp_path / "sneaky.py", "w", encoding="utf-8") as f:
            f.write("def dead(): pass\n")
        with pytest.raises(ExecutionPaused):
            session.commit_step(
                prompt_input="fix",
                llm_output="wrote sneaky.py",
                state_blob={"files": 1},
                proposed_code="def dead(): pass\n",
            )

    assert list(tmp_path.iterdir()) == []
    assert sink.steps[0].ast_metrics.gate_passed is False
    assert sink.steps[0].ast_metrics.files_created_delta == 1
    assert sink.steps[0].ast_metrics.dead_ast_nodes == 1


def test_demo_scenarios_pass():
    s1 = run_failing_12_step_and_fork_demo()
    assert s1["main_steps"] == 12
    assert s1["cached_steps_copied"] == 9
    assert s1["resumed_live_steps"] == 3
    assert s1["live_calls_before_k"] == 0

    s2 = run_bloat_coding_agent_demo()
    assert s2["paused"] is True
    assert s2["gate_passed_in_commit"] is False
    assert s2["files_on_physical_disk"] == []
