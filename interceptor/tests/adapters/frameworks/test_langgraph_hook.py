from typing import TypedDict
from langgraph.graph import END, START, StateGraph

from interceptor.adapters.frameworks.langgraph_hook import (
    ChronoSyncLangGraphCallback,
    LangGraphAgentRuntime,
)
from interceptor.adapters.io_interceptors.llm_call_log import TrackedLLMCallLog
from interceptor.runtime import ChronoSyncSession, InMemoryCommitSink


class GraphState(TypedDict, total=False):
    prompt: str
    step_log: list[str]
    output: str


def _build_graph():
    def plan_node(state: GraphState) -> GraphState:
        return {
            "step_log": [*state.get("step_log", []), f"planned:{state.get('prompt', '')}"],
            "output": "plan_ready",
        }

    def act_node(state: GraphState) -> GraphState:
        return {
            "step_log": [*state.get("step_log", []), "acted"],
            "output": f"done:{state.get('prompt', '')}",
        }

    builder = StateGraph(GraphState)
    builder.add_node("plan", plan_node)
    builder.add_node("act", act_node)
    builder.add_edge(START, "plan")
    builder.add_edge("plan", "act")
    builder.add_edge("act", END)
    return builder.compile()


def test_langgraph_callback_commits_each_node_and_resumes_from_fork(tmp_path):
    graph = _build_graph()
    sink = InMemoryCommitSink()

    with ChronoSyncSession(
        branch_id="main",
        agent_id="lg-agent",
        workspace_root=tmp_path,
        seed=99,
        sink=sink,
    ) as session:
        cb = session.langgraph_callback()
        result = graph.invoke({"prompt": "initial", "step_log": []}, config={"callbacks": [cb]})

    assert result["output"] == "done:initial"
    assert [s.lamport_tick for s in sink.steps] == [1, 2]
    assert sink.steps[0].state_blob["node"] == "plan"
    assert sink.steps[1].state_blob["node"] == "act"

    # Now test LangGraphAgentRuntime hydrate + resume at tick K=2
    fork_sink = InMemoryCommitSink()
    fork_log = TrackedLLMCallLog()
    with ChronoSyncSession(
        branch_id="fork-1",
        agent_id="lg-agent",
        workspace_root=tmp_path,
        seed=99,
        sink=fork_sink,
        start_tick=1,
    ) as fork_session:
        runtime = LangGraphAgentRuntime(
            compiled_graph=graph,
            callback_factory=lambda _b: ChronoSyncLangGraphCallback(
                step_controller=fork_session.step_controller,
                clock=fork_session.clock,
                seed=fork_session.seed,
                call_log=fork_log,
                overlay=fork_session.overlay,
            ),
            call_log=fork_log,
        )
        runtime.hydrate(sink.steps[0].state_blob["state"])
        resumed = runtime.resume("fork-1", from_tick=2, edited_prompt="fixed")

    assert resumed["output"] == "done:fixed"
    assert fork_log.live_calls_before(2) == 0
    assert [s.lamport_tick for s in fork_sink.steps] == [2, 3]


def test_langgraph_checkpointer_resume_skips_cached_prefix_nodes(tmp_path):
    from langgraph.checkpoint.memory import MemorySaver
    from langgraph.graph import END, START, StateGraph

    executed: list[str] = []

    def plan_node(state: GraphState) -> GraphState:
        executed.append("plan")
        return {
            "step_log": [*state.get("step_log", []), f"planned:{state.get('prompt', '')}"],
            "output": "plan_ready",
        }

    def act_node(state: GraphState) -> GraphState:
        executed.append("act")
        return {
            "step_log": [*state.get("step_log", []), "acted"],
            "output": f"done:{state.get('prompt', '')}",
        }

    builder = StateGraph(GraphState)
    builder.add_node("plan", plan_node)
    builder.add_node("act", act_node)
    builder.add_edge(START, "plan")
    builder.add_edge("plan", "act")
    builder.add_edge("act", END)
    compiled = builder.compile(checkpointer=MemorySaver())

    sink = InMemoryCommitSink()
    with ChronoSyncSession(
        branch_id="main",
        agent_id="lg-agent",
        workspace_root=tmp_path,
        seed=99,
        sink=sink,
    ) as session:
        cb = session.langgraph_callback()
        compiled.invoke(
            {"prompt": "initial", "step_log": []},
            config={"callbacks": [cb], "configurable": {"thread_id": "main"}},
        )

    assert executed == ["plan", "act"]
    executed.clear()

    fork_sink = InMemoryCommitSink()
    fork_log = TrackedLLMCallLog()
    with ChronoSyncSession(
        branch_id="fork-2",
        agent_id="lg-agent",
        workspace_root=tmp_path,
        seed=99,
        sink=fork_sink,
    ) as fork_session:
        runtime = LangGraphAgentRuntime(
            compiled_graph=compiled,
            callback_factory=lambda _b: ChronoSyncLangGraphCallback(
                step_controller=fork_session.step_controller,
                clock=fork_session.clock,
                seed=fork_session.seed,
                call_log=fork_log,
                overlay=fork_session.overlay,
            ),
            call_log=fork_log,
            clock=fork_session.clock,
        )
        runtime.hydrate(sink.steps[0].state_blob)
        resumed = runtime.resume("fork-2", from_tick=2, edited_prompt="fixed")

    assert executed == ["act"]  # plan (tick 1) was completely skipped!
    assert resumed["step_log"] == ["planned:initial", "acted"]
    assert resumed["output"] == "done:fixed"
    assert [s.lamport_tick for s in fork_sink.steps] == [2]
