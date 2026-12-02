import pytest

from interceptor.adapters.frameworks.crewai_hook import (
    ChronoSyncCrewAIHook,
    CrewAIAgentRuntime,
)
from interceptor.adapters.io_interceptors.llm_call_log import TrackedLLMCallLog
from interceptor.controllers.step_controller import ExecutionPaused
from interceptor.models.contract import ChangeContract
from interceptor.runtime import ChronoSyncSession, InMemoryCommitSink


def test_crewai_hook_locks_sampling_params_and_commits_steps(tmp_path):
    sink = InMemoryCommitSink()
    with ChronoSyncSession(
        branch_id="crew-main",
        agent_id="crew-agent",
        workspace_root=tmp_path,
        seed=1234,
        contract=ChangeContract(max_allowed_files=0, max_dead_nodes=0),
        sink=sink,
    ) as session:
        hook = session.crewai_hook()
        params = hook.before_llm_call({"prompt": "Analyze NVDA", "temperature": 0.9}, model="gpt-4o")
        assert "seed" in params
        hook.after_llm_call("Summary ready", token_cost=0.005)
        hook.step_callback({"state_blob": {"summary": "NVDA ok"}})

        assert len(sink.steps) == 1
        assert sink.steps[0].lamport_tick == 1
        assert sink.steps[0].llm_output == "Summary ready"

        # Now simulate a bloat violation in step 2
        with pytest.raises(ExecutionPaused):
            hook.task_callback({
                "prompt_input": "Write patch",
                "llm_output": "Added dead function",
                "proposed_code": "def unreachable():\n    return 1\n",
            })

    assert len(sink.steps) == 2
    assert sink.steps[1].ast_metrics.gate_passed is False


def test_crewai_runtime_hydrate_and_resume(tmp_path):
    sink = InMemoryCommitSink()
    log = TrackedLLMCallLog()
    with ChronoSyncSession(
        branch_id="crew-fork",
        agent_id="crew-agent",
        workspace_root=tmp_path,
        seed=1234,
        sink=sink,
        start_tick=2,
    ) as session:
        def runner(state, hook: ChronoSyncCrewAIHook, from_tick: int):
            hook.before_llm_call({"prompt": state["prompt"]}, model="gpt-4o")
            hook.after_llm_call("Resumed output", token_cost=0.001)
            hook.step_callback({"state_blob": {"from_tick": from_tick, **state}})
            return state

        runtime = CrewAIAgentRuntime(
            runner=runner,
            hook_factory=lambda _b: ChronoSyncCrewAIHook(
                step_controller=session.step_controller,
                clock=session.clock,
                seed=session.seed,
                call_log=log,
            ),
            call_log=log,
        )
        runtime.hydrate({"context": "step-2-state"})
        runtime.resume("crew-fork", from_tick=3, edited_prompt="Use strict JSON")

    assert log.live_calls_before(3) == 0
    assert sink.steps[0].lamport_tick == 3
    assert sink.steps[0].prompt_input == "Use strict JSON"
