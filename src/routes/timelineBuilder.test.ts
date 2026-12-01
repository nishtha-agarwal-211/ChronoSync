import test from "node:test";
import assert from "node:assert/strict";
import {
  buildEdges,
  buildNodes,
  buildSnapshotsByTick,
  serializeBranchInfo,
  type TimelineStepInput,
} from "./timelineBuilder.js";

test("buildNodes orders steps by lamport_tick", () => {
  const steps: TimelineStepInput[] = [
    {
      branchId: "main",
      lamportTick: 3,
      isCachedCow: false,
      node: {
        nodeId: "n3",
        agentId: "agent-1",
        stateHash: "h3",
        llmOutput: "out3",
        tokenCost: 0.3,
        guardrail: { gatePassed: true },
      },
    },
    {
      branchId: "main",
      lamportTick: 1,
      isCachedCow: true,
      node: {
        nodeId: "n1",
        agentId: "agent-1",
        stateHash: "h1",
        llmOutput: "out1",
        tokenCost: 0.1,
        guardrail: null,
      },
    },
    {
      branchId: "main",
      lamportTick: 2,
      isCachedCow: false,
      node: {
        nodeId: "n2",
        agentId: "agent-1",
        stateHash: "h2",
        llmOutput: "out2",
        tokenCost: { toNumber: () => 0.2 },
        guardrail: { gatePassed: false },
      },
    },
  ];

  const nodes = buildNodes(steps);
  assert.deepEqual(
    nodes.map((n) => n.lamport_tick),
    [1, 2, 3]
  );
  assert.deepEqual(
    nodes.map((n) => n.node_id),
    ["n1", "n2", "n3"]
  );
  assert.equal(nodes[1]?.token_cost, 0.2);
});

test("buildEdges returns nodes.length - 1 consecutive edges", () => {
  const nodes = buildNodes([
    {
      branchId: "main",
      lamportTick: 0,
      isCachedCow: false,
      node: {
        nodeId: "n0",
        agentId: "a",
        stateHash: "h0",
        llmOutput: "o0",
        tokenCost: 1,
      },
    },
    {
      branchId: "main",
      lamportTick: 1,
      isCachedCow: false,
      node: {
        nodeId: "n1",
        agentId: "a",
        stateHash: "h1",
        llmOutput: "o1",
        tokenCost: 2,
      },
    },
    {
      branchId: "main",
      lamportTick: 2,
      isCachedCow: false,
      node: {
        nodeId: "n2",
        agentId: "a",
        stateHash: "h2",
        llmOutput: "o2",
        tokenCost: 3,
      },
    },
  ]);

  const edges = buildEdges(nodes);
  assert.equal(edges.length, nodes.length - 1);
  assert.deepEqual(edges, [
    { id: "edge-n0-n1", source: "n0", target: "n1" },
    { id: "edge-n1-n2", source: "n1", target: "n2" },
  ]);
});

test("missing guardrail defaults gate_passed to true and preserves is_cached_cow", () => {
  const nodes = buildNodes([
    {
      branchId: "fork-1",
      lamportTick: 0,
      isCachedCow: true,
      node: {
        nodeId: "n-cow",
        agentId: "a",
        stateHash: "h0",
        llmOutput: "o0",
        tokenCost: 0,
        guardrail: null,
      },
    },
    {
      branchId: "fork-1",
      lamportTick: 1,
      isCachedCow: false,
      node: {
        nodeId: "n-fail",
        agentId: "a",
        stateHash: "h1",
        llmOutput: "o1",
        tokenCost: 5,
        guardrail: { gatePassed: false },
      },
    },
  ]);

  assert.equal(nodes[0]?.gate_passed, true);
  assert.equal(nodes[0]?.is_cached_cow, true);
  assert.equal(nodes[1]?.gate_passed, false);
  assert.equal(nodes[1]?.is_cached_cow, false);
});

test("serializeBranchInfo serializes BigInt lockedPrngSeed as string", () => {
  const info = serializeBranchInfo({
    branchId: "branch-1",
    name: null,
    parentBranchId: "main",
    forkLamportTick: 6,
    lockedPrngSeed: 987654321098765432n,
  });

  assert.deepEqual(info, {
    branch_id: "branch-1",
    name: "",
    parent_branch_id: "main",
    fork_lamport_tick: 6,
    locked_prng_seed: "987654321098765432",
  });
  assert.equal(typeof info.locked_prng_seed, "string");
});

test("empty steps produce empty arrays and empty snapshots object", () => {
  const nodes = buildNodes([]);
  const edges = buildEdges(nodes);
  const snapshots = buildSnapshotsByTick([]);

  assert.deepEqual(nodes, []);
  assert.deepEqual(edges, []);
  assert.deepEqual(snapshots, {});
});

test("buildSnapshotsByTick includes prompt_input and memory_blob_json when present", () => {
  const snapshots = buildSnapshotsByTick([
    {
      branchId: "main",
      lamportTick: 2,
      isCachedCow: false,
      node: {
        nodeId: "n2",
        agentId: "a",
        stateHash: "h2",
        promptInput: "fix bug",
        llmOutput: "patched",
        tokenCost: 0.01,
        snapshot: { memoryBlobJson: { step: 2, fixed: true } },
      },
    },
  ]);

  assert.deepEqual(snapshots["2"], {
    state_hash: "h2",
    llm_output: "patched",
    prompt_input: "fix bug",
    memory_blob_json: { step: 2, fixed: true },
  });
});
