import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
import { app } from "../app.js";
import { prisma } from "../db.js";
import type { Rfc6902Patch } from "./jsonPatch.js";
import { buildPayload } from "./jsonPatch.fixture.js";

const run = Date.now();
let server: Server;
let base: string;

before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(async () => {
  server.close();
  await prisma.$disconnect();
});

const post = (path: string, body: unknown) =>
  fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const commitBody = (branch_id: string, agent_id: string, tick: number, state: object) => ({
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

async function bootstrap() {
  const a = (await (await post("/agents", { model_name: "api-test" })).json()) as { agent_id: string };
  const b = (await (await post("/branches", { name: "api-test", locked_prng_seed: 1 })).json()) as {
    branch_id: string;
  };
  return { agent: a.agent_id, branch: b.branch_id };
}

test("commit: bad body -> 400", async () => {
  const r = await post("/steps/commit", { branch_id: "x" });
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { error: string }).error, "invalid_body");
});

test("commit: ok -> 201, duplicate tick -> 409, unknown branch -> 404", async () => {
  const { agent, branch } = await bootstrap();
  const ok = await post("/steps/commit", commitBody(branch, agent, 1, { api: run }));
  assert.equal(ok.status, 201);
  const body = (await ok.json()) as { state_hash: string; gate_passed: boolean };
  assert.equal(body.state_hash.length, 64);

  const dup = await post("/steps/commit", commitBody(branch, agent, 1, { api: run, again: true }));
  assert.equal(dup.status, 409);

  const ghost = await post("/steps/commit", commitBody("no-such-branch", agent, 1, { ghost: run }));
  assert.equal(ghost.status, 404);
});

test("fork: 201 on valid, 400 without edit, 404 unknown parent, 422 empty parent", async () => {
  const { agent, branch } = await bootstrap();
  for (let t = 1; t <= 3; t++) {
    await post("/steps/commit", commitBody(branch, agent, t, { fork: run, t }));
  }

  const ok = await post("/branches/fork", {
    parent_branch_id: branch, fork_lamport_tick: 3, locked_prng_seed: 1, edited_prompt: "x",
  });
  assert.equal(ok.status, 201);
  const j = (await ok.json()) as { cached_steps_copied: number; replay_token_cost: number };
  assert.equal(j.cached_steps_copied, 2);
  assert.equal(j.replay_token_cost, 0);

  const noEdit = await post("/branches/fork", {
    parent_branch_id: branch, fork_lamport_tick: 3, locked_prng_seed: 1,
  });
  assert.equal(noEdit.status, 400);

  const ghost = await post("/branches/fork", {
    parent_branch_id: "nope", fork_lamport_tick: 3, locked_prng_seed: 1, edited_prompt: "x",
  });
  assert.equal(ghost.status, 404);

  const empty = await bootstrap();
  const nothing = await post("/branches/fork", {
    parent_branch_id: empty.branch, fork_lamport_tick: 2, locked_prng_seed: 1, edited_prompt: "x",
  });
  assert.equal(nothing.status, 422);
});

test("state loader: returns blob at tick, 404 when missing", async () => {
  const { agent, branch } = await bootstrap();
  await post("/steps/commit", commitBody(branch, agent, 1, { loader: run }));
  const hit = await fetch(`${base}/branches/${branch}/state/1`);
  assert.deepEqual(await hit.json(), { loader: run });
  const miss = await fetch(`${base}/branches/${branch}/state/9`);
  assert.equal(miss.status, 404);
});

test("GET /branches lists root and fork metadata", async () => {
  const { agent, branch } = await bootstrap();
  for (const tick of [1, 2]) {
    const step = await post("/steps/commit", commitBody(branch, agent, tick, { branch, tick }));
    assert.equal(step.status, 201);
    await step.json();
  }

  const fork = await post("/branches/fork", {
    parent_branch_id: branch, fork_lamport_tick: 2, locked_prng_seed: 1, edited_prompt: "x",
    new_branch_name: "api-test-fork",
  });
  assert.equal(fork.status, 201);
  const { new_branch_id: forkId } = await fork.json();

  const response = await fetch(`${base}/branches`);
  assert.equal(response.status, 200);
  const branches = await response.json() as Array<{ branch_id: string }>;
  assert.deepEqual(branches.find((item) => item.branch_id === branch), {
    branch_id: branch, name: "api-test", parent_branch_id: null, fork_lamport_tick: null,
  });
  assert.deepEqual(branches.find((item) => item.branch_id === forkId), {
    branch_id: forkId, name: "api-test-fork", parent_branch_id: branch, fork_lamport_tick: 2,
  });
});

test("GET /branches/:id/timeline returns ordered nodes, edges, and snapshots", async () => {
  const { agent, branch } = await bootstrap();
  const commit = async (tick: number) => {
    const response = await post("/steps/commit", commitBody(branch, agent, tick, { branch, tick }));
    assert.equal(response.status, 201);
    return await response.json() as { node_id: string; state_hash: string };
  };
  const second = await commit(2);
  const first = await commit(1);

  const response = await fetch(`${base}/branches/${branch}/timeline`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    branch_info: {
      branch_id: branch, name: "api-test", parent_branch_id: null, fork_lamport_tick: null,
      locked_prng_seed: "1",
    },
    nodes: [first, second].map(({ node_id, state_hash }, index) => ({
      node_id, branch_id: branch, lamport_tick: index + 1, agent_id: agent, state_hash,
      token_cost: 0.001, is_cached_cow: false, gate_passed: true,
    })),
    edges: [{ id: `edge-${first.node_id}-${second.node_id}`, source: first.node_id, target: second.node_id }],
    snapshots_by_tick: {
      "1": { state_hash: first.state_hash, llm_output: "o" },
      "2": { state_hash: second.state_hash, llm_output: "o" },
    },
  });

  const missing = await fetch(`${base}/branches/no-such-branch/timeline`);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "branch_not_found" });
});

test("GET /branches/:id/events streams timeline updates after a commit", async () => {
  const missing = await fetch(`${base}/branches/no-such-branch/events`);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "branch_not_found" });

  const { agent, branch } = await bootstrap();
  const response = await fetch(`${base}/branches/${branch}/events`, {
    signal: AbortSignal.timeout(8000),
  });
  assert.ok(response.body);
  const reader = response.body.getReader();
  try {
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream\b/);

    const commit = await post("/steps/commit", commitBody(branch, agent, 1, { event: branch }));
    assert.equal(commit.status, 201);
    await commit.json();

    const decoder = new TextDecoder();
    let event = "";
    while (!event.includes("\n\n")) {
      const { value, done } = await reader.read();
      assert.equal(done, false, "stream ended before the timeline update");
      event += decoder.decode(value, { stream: true });
    }
    const [type, data] = event.split("\n");
    assert.equal(type, "event: timeline-updated");
    assert.ok(data && data.startsWith("data: "));
    assert.deepEqual(JSON.parse(data.slice(6)), { branch_id: branch, lamport_tick: 1 });
  } finally {
    await reader.cancel();
  }
});

type DiffResponse = {
  diff_id: string;
  vector_cosine_distance: number | null;
  rfc6902_patches: Rfc6902Patch[];
};

const compare = (left: string, right: string) =>
  post("/diffs/compare", { left_state_hash: left, right_state_hash: right });

async function compared(left: string, right: string): Promise<DiffResponse> {
  const response = await compare(left, right);
  assert.equal(response.status, 200);
  return await response.json() as DiffResponse;
}

const embedding = (x: number, y: number) => [x, y, ...Array<number>(1534).fill(0)];

test("POST /diffs/compare persists pgvector distance and ordered patches with one ID", async () => {
  const { agent, branch } = await bootstrap();
  const leftResponse = await post("/steps/commit", {
    ...commitBody(branch, agent, 1, { branch, drop: null, keep: 1 }),
    embedding: embedding(1, 0),
  });
  const rightResponse = await post("/steps/commit", {
    ...commitBody(branch, agent, 2, { branch, keep: 2, add: null }),
    embedding: embedding(3, 4),
  });
  assert.equal(leftResponse.status, 201);
  assert.equal(rightResponse.status, 201);
  const { state_hash: left } = await leftResponse.json() as { state_hash: string };
  const { state_hash: right } = await rightResponse.json() as { state_hash: string };

  const [diff, concurrent] = await Promise.all([compared(left, right), compared(left, right)]);
  assert.ok(diff.diff_id);
  assert.ok(diff.vector_cosine_distance !== null && Math.abs(diff.vector_cosine_distance - 0.4) < 1e-6);
  assert.deepEqual(diff.rfc6902_patches, [
    { op: "remove", path: "/drop", old_value: null },
    { op: "replace", path: "/keep", old_value: 1, new_value: 2 },
    { op: "add", path: "/add", new_value: null },
  ]);
  assert.deepEqual(concurrent, diff);
  assert.deepEqual(await compared(left, right), diff);

  const stored = await prisma.stateDiff.findUniqueOrThrow({
    where: { diffId: diff.diff_id },
    include: { patches: { orderBy: { patchIdx: "asc" } } },
  });
  assert.equal(stored.vectorCosineDistance, diff.vector_cosine_distance);
  assert.deepEqual(stored.patches.map(({ patchIdx, op, path }) => ({ patchIdx, op, path })), [
    { patchIdx: 0, op: "remove", path: "/drop" },
    { patchIdx: 1, op: "replace", path: "/keep" },
    { patchIdx: 2, op: "add", path: "/add" },
  ]);
});

test("POST /diffs/compare persists null distances and equal-hash results", async () => {
  const left = randomBytes(32).toString("hex");
  const right = randomBytes(32).toString("hex");
  await prisma.stateSnapshot.createMany({
    data: [
      { stateHash: left, memoryBlobJson: { version: 1 } },
      { stateHash: right, memoryBlobJson: { version: 2 } },
    ],
  });
  const diff = await compared(left, right);
  assert.ok(diff.diff_id);
  assert.equal(diff.vector_cosine_distance, null);
  assert.deepEqual(diff.rfc6902_patches, [{ op: "replace", path: "/version", old_value: 1, new_value: 2 }]);
  assert.deepEqual(await compared(left, right), diff);
  const stored = await prisma.stateDiff.findUniqueOrThrow({
    where: { diffId: diff.diff_id },
    include: { patches: true },
  });
  assert.equal(stored.vectorCosineDistance, null);
  assert.equal(stored.patches.length, 1);

  const equal = await compared(left, left);
  assert.ok(equal.diff_id);
  assert.equal(equal.vector_cosine_distance, 0);
  assert.deepEqual(equal.rfc6902_patches, []);
  assert.deepEqual(await compared(left, left), equal);
});

test("POST /diffs/compare rejects invalid requests and missing snapshots", async () => {
  const invalid = await post("/diffs/compare", { left_state_hash: "a" });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: "invalid_body" });

  for (const [left, right] of [["missing-left", "missing-right"], ["missing", "missing"]] as const) {
    const missing = await compare(left, right);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: "snapshot_not_found" });
  }
});

test("POST /diffs/compare has P95 < 50 ms for uncached 1 MB snapshots in Postgres", async (t) => {
  const leftBlob = JSON.stringify(buildPayload(false));
  const rightBlob = JSON.stringify(buildPayload(true));
  for (const blob of [leftBlob, rightBlob]) {
    const bytes = Buffer.byteLength(blob);
    assert.ok(bytes >= 1_000_000 && bytes <= 1_100_000, `snapshot has ${bytes} bytes`);
  }

  const warmups = 5;
  const samples = 30;
  const left = randomBytes(32).toString("hex");
  const rights = Array.from({ length: warmups + samples }, () => randomBytes(32).toString("hex"));
  const vectorLiteral = (x: number, y: number) => `[${embedding(x, y).join(",")}]`;
  const leftVector = vectorLiteral(1, 0);
  const rightVector = vectorLiteral(3, 4);
  try {
    // Use a fresh hash pair for each call so every sample computes and persists a diff.
    await prisma.$executeRaw`
      INSERT INTO "state_snapshots" ("state_hash", "memory_blob_json", "embedding_vector")
      VALUES (${left}, ${leftBlob}::jsonb, ${leftVector}::vector)
    `;
    await prisma.$executeRaw`
      INSERT INTO "state_snapshots" ("state_hash", "memory_blob_json", "embedding_vector")
      SELECT hash, ${rightBlob}::jsonb, ${rightVector}::vector
      FROM unnest(${rights}::text[]) AS hash
    `;
    const timings: number[] = [];
    for (const [index, hash] of rights.entries()) {
      const start = performance.now();
      const diff = await compared(left, hash);
      const elapsed = performance.now() - start;
      assert.ok(diff.diff_id);
      assert.ok(diff.vector_cosine_distance !== null && Math.abs(diff.vector_cosine_distance - 0.4) < 1e-6);
      assert.equal(diff.rfc6902_patches.length, 147);
      if (index >= warmups) timings.push(elapsed);
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[Math.ceil(0.95 * samples) - 1]!;
    t.diagnostic(`Uncached HTTP P95 over ${samples} samples: ${p95.toFixed(2)} ms`);
    assert.ok(p95 < 50, `P95 ${p95.toFixed(2)} ms exceeded the 50 ms target`);
  } finally {
    await prisma.$transaction([
      prisma.diffPatch.deleteMany({ where: { diff: { leftStateHash: left } } }),
      prisma.stateDiff.deleteMany({ where: { leftStateHash: left } }),
      prisma.stateSnapshot.deleteMany({ where: { stateHash: { in: [left, ...rights] } } }),
    ]);
  }
});
