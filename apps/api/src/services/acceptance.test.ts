import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db.js";
import { sha256Hex } from "../canonical.js";
import { commitStep } from "./commitStep.js";
import { forkBranch, ForkError } from "./forkBranch.js";

const run = Date.now();
const step = (branch_id: string, agent_id: string, tick: number, state: Record<string, unknown>) => ({
  branch_id,
  lamport_tick: tick,
  agent_id,
  prompt_input: "p",
  llm_output: "o",
  token_cost: 0.001,
  state_blob: state,
  embedding: Array.from({ length: 1536 }, (_, j) => Math.sin(tick * 31 + j)),
  io_logs: [],
  ast_metrics: { net_loc_delta: 0, dead_ast_nodes: 0, files_created_delta: 0, gate_passed: true },
});

const agent = await prisma.agent.create({ data: { modelName: "test" } });
after(() => prisma.$disconnect());

test("identical state committed twice -> one snapshot row", async () => {
  const br = await prisma.branch.create({ data: { name: "t-dup", lockedPrngSeed: 1n } });
  const a = await commitStep(step(br.branchId, agent.agentId, 0, { dup: run }));
  const b = await commitStep(step(br.branchId, agent.agentId, 1, { dup: run }));
  assert.equal(a.state_hash, b.state_hash);
  assert.equal(await prisma.stateSnapshot.count({ where: { stateHash: a.state_hash } }), 1);
});

test("fork at step 19 of 20 copies 19 pointers and adds no snapshot/node rows", async () => {
  const main = await prisma.branch.create({ data: { name: "t-main", lockedPrngSeed: 1n } });
  const states = Array.from({ length: 20 }, (_, t) => ({ run, t }));
  for (let t = 0; t < 20; t++) await commitStep(step(main.branchId, agent.agentId, t, states[t]!));

  const hashes = states.slice(0, 19).map((s) => sha256Hex(s));
  const snaps = () => prisma.stateSnapshot.count({ where: { stateHash: { in: hashes } } });
  const nodes = () => prisma.executionNode.count({ where: { agentId: agent.agentId } });
  const [snapsBefore, nodesBefore] = [await snaps(), await nodes()];

  const r = await forkBranch({
    parent_branch_id: main.branchId, fork_lamport_tick: 19, locked_prng_seed: 1, edited_prompt: "x",
  });

  assert.equal(r.cached_steps_copied, 19);
  assert.equal(r.replay_token_cost, 0);
  assert.equal(await prisma.branchStepMap.count({ where: { branchId: r.new_branch_id, isCachedCow: true } }), 19);
  assert.equal(snapsBefore, 19);
  assert.equal(await snaps(), snapsBefore);
  assert.equal(await nodes(), nodesBefore);
});

test("failed fork leaves no partial rows", async () => {
  const empty = await prisma.branch.create({ data: { name: "t-empty", lockedPrngSeed: 1n } });
  const branches = await prisma.branch.count();
  const map = await prisma.branchStepMap.count();
  await assert.rejects(
    forkBranch({ parent_branch_id: empty.branchId, fork_lamport_tick: 5, locked_prng_seed: 1, edited_prompt: "x" }),
    (e) => e instanceof ForkError && e.code === "nothing_to_fork",
  );
  assert.equal(await prisma.branch.count(), branches);
  assert.equal(await prisma.branchStepMap.count(), map);
});

test("failed commit (unknown agent) leaves no snapshot", async () => {
  const br = await prisma.branch.create({ data: { name: "t-orphan", lockedPrngSeed: 1n } });
  const state = { orphan: run };
  await assert.rejects(commitStep(step(br.branchId, "no-such-agent", 0, state)));
  assert.equal(await prisma.stateSnapshot.count({ where: { stateHash: sha256Hex(state) } }), 0);
});

test("duplicate tick on a branch is rejected and rolled back", async () => {
  const br = await prisma.branch.create({ data: { name: "t-tick", lockedPrngSeed: 1n } });
  await commitStep(step(br.branchId, agent.agentId, 1, { tick: run }));
  const second = { tick: run, other: true };
  await assert.rejects(
    commitStep(step(br.branchId, agent.agentId, 1, second)),
    (e: any) => e.code === "P2002",
  );
  assert.equal(await prisma.stateSnapshot.count({ where: { stateHash: sha256Hex(second) } }), 0);
  assert.equal(await prisma.branchStepMap.count({ where: { branchId: br.branchId } }), 1);
});

test("commit stores max_allowed_files in ast_vfs_guardrails", async () => {
  const br = await prisma.branch.create({ data: { name: "t-guard", lockedPrngSeed: 1n } });
  const node = await commitStep({
    ...step(br.branchId, agent.agentId, 0, { guard: run }),
    ast_metrics: {
      net_loc_delta: 5,
      dead_ast_nodes: 0,
      files_created_delta: 2,
      max_allowed_files: 3,
      gate_passed: true,
    },
  });
  const g = await prisma.astVfsGuardrail.findUnique({ where: { nodeId: node.node_id } });
  assert.equal(g?.maxAllowedFiles, 3);
  assert.equal(g?.filesCreatedDelta, 2);
});

test("fork beyond parent's last step is rejected", async () => {
  const main = await prisma.branch.create({ data: { name: "t-short", lockedPrngSeed: 1n } });
  for (let t = 0; t < 3; t++) await commitStep(step(main.branchId, agent.agentId, t, { short: run, t }));
  await assert.rejects(
    forkBranch({ parent_branch_id: main.branchId, fork_lamport_tick: 10, locked_prng_seed: 1, edited_prompt: "x" }),
    (e) => e instanceof ForkError && e.code === "fork_tick_beyond_parent",
  );
});

test("fork stores new_branch_name", async () => {
  const main = await prisma.branch.create({ data: { name: "t-name", lockedPrngSeed: 1n } });
  for (let t = 0; t < 3; t++) await commitStep(step(main.branchId, agent.agentId, t, { named: run, t }));
  const r = await forkBranch({
    parent_branch_id: main.branchId, fork_lamport_tick: 2, locked_prng_seed: 1,
    new_branch_name: "try-b", edited_prompt: "x",
  });
  const b = await prisma.branch.findUnique({ where: { branchId: r.new_branch_id } });
  assert.equal(b?.name, "try-b");
});

test("mid-transaction failure rolls back node, map row and snapshot", async () => {
  const br = await prisma.branch.create({ data: { name: "t-mid", lockedPrngSeed: 1n } });
  const state = { midfail: run };
  const nodesBefore = await prisma.executionNode.count();

  await assert.rejects(
    commitStep({
      ...step(br.branchId, agent.agentId, 0, state),
      io_logs: [ // duplicate (node_id, io_seq_no) -> fails AFTER node + map rows were inserted
        { io_seq_no: 0, kind: "http", req_payload: {}, res_payload: {} },
        { io_seq_no: 0, kind: "http", req_payload: {}, res_payload: {} },
      ],
    }),
  );

  assert.equal(await prisma.executionNode.count(), nodesBefore);
  assert.equal(await prisma.branchStepMap.count({ where: { branchId: br.branchId } }), 0);
  assert.equal(await prisma.stateSnapshot.count({ where: { stateHash: sha256Hex(state) } }), 0);
});

test("1MB state blob round-trips byte-exact", async () => {
  const br = await prisma.branch.create({ data: { name: "t-big", lockedPrngSeed: 1n } });
  const big = { run, items: Array.from({ length: 12_000 }, (_, i) => ({ i, s: `${i}-${"abcdefghij".repeat(7)}` })) };
  const r = await commitStep(step(br.branchId, agent.agentId, 0, big));
  const row = await prisma.stateSnapshot.findUnique({ where: { stateHash: r.state_hash } });
  assert.equal(sha256Hex(row!.memoryBlobJson), r.state_hash);
});

