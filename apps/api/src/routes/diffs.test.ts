import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { app } from "../app.js";
import { canonicalJson, sha256Hex } from "../canonical.js";
import { prisma } from "../db.js";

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

const makeEmbedding = (seed: number) =>
  Array.from({ length: 1536 }, (_, i) => Math.sin(seed * 31 + i));

async function insertSnapshot(state: Record<string, unknown>, embedding: number[] | null) {
  const stateHash = sha256Hex(state);
  const blobJson = canonicalJson(state);
  if (embedding === null) {
    await prisma.$executeRaw`
      INSERT INTO "state_snapshots" ("state_hash", "memory_blob_json", "embedding_vector")
      VALUES (${stateHash}, ${blobJson}::jsonb, NULL)
      ON CONFLICT ("state_hash") DO NOTHING`;
  } else {
    const vector = `[${embedding.join(",")}]`;
    await prisma.$executeRaw`
      INSERT INTO "state_snapshots" ("state_hash", "memory_blob_json", "embedding_vector")
      VALUES (${stateHash}, ${blobJson}::jsonb, ${vector}::vector)
      ON CONFLICT ("state_hash") DO NOTHING`;
  }
  return stateHash;
}

test("diffs/compare: validates body and returns 404 for unknown snapshots", async () => {
  const bad = await post("/diffs/compare", { left_state_hash: "" });
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { error: string }).error, "invalid_body");

  const miss = await post("/diffs/compare", {
    left_state_hash: "0".repeat(64),
    right_state_hash: "1".repeat(64),
  });
  assert.equal(miss.status, 404);
  assert.equal(((await miss.json()) as { error: string }).error, "snapshot_not_found");
});

test("diffs/compare: identical hash fast-path returns distance 0 and empty patches", async () => {
  const hash = await insertSnapshot({ run, same: true }, makeEmbedding(1));

  const res = await post("/diffs/compare", {
    left_state_hash: hash,
    right_state_hash: hash,
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    diff_id: string;
    vector_cosine_distance: number | null;
    rfc6902_patches: unknown[];
  };
  assert.equal(typeof body.diff_id, "string");
  assert.equal(body.vector_cosine_distance, 0);
  assert.deepEqual(body.rfc6902_patches, []);

  // Second request hits cached StateDiff row.
  const cached = await post("/diffs/compare", {
    left_state_hash: hash,
    right_state_hash: hash,
  });
  assert.equal(cached.status, 200);
  const cachedBody = (await cached.json()) as { diff_id: string };
  assert.equal(cachedBody.diff_id, body.diff_id);
});

test("diffs/compare: computes pgvector distance + RFC 6902 patches and persists atomically", async () => {
  const leftHash = await insertSnapshot(
    { run, side: "left", keep: 1, drop: "old" },
    makeEmbedding(10),
  );
  const rightHash = await insertSnapshot(
    { run, side: "right", keep: 1, extra: "new" },
    makeEmbedding(25),
  );

  const res = await post("/diffs/compare", {
    left_state_hash: leftHash,
    right_state_hash: rightHash,
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    diff_id: string;
    vector_cosine_distance: number | null;
    rfc6902_patches: Array<{ op: string; path: string; old_value?: unknown; new_value?: unknown }>;
  };

  assert.equal(typeof body.diff_id, "string");
  assert.equal(typeof body.vector_cosine_distance, "number");
  assert.ok(body.vector_cosine_distance! >= 0 && body.vector_cosine_distance! <= 1);
  assert.deepEqual(body.rfc6902_patches, [
    { op: "remove", path: "/drop", old_value: "old" },
    { op: "replace", path: "/side", old_value: "left", new_value: "right" },
    { op: "add", path: "/extra", new_value: "new" },
  ]);

  const persisted = await prisma.stateDiff.findUnique({
    where: { diffId: body.diff_id },
    include: { patches: { orderBy: { patchIdx: "asc" } } },
  });
  assert.ok(persisted);
  assert.equal(persisted.patches.length, 3);
});

test("diffs/compare: handles NULL embeddings gracefully", async () => {
  const leftHash = await insertSnapshot({ run, nullEmb: "a" }, null);
  const rightHash = await insertSnapshot({ run, nullEmb: "b" }, null);

  const res = await post("/diffs/compare", {
    left_state_hash: leftHash,
    right_state_hash: rightHash,
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    diff_id: string;
    vector_cosine_distance: number | null;
    rfc6902_patches: Array<{ op: string; path: string }>;
  };
  assert.equal(typeof body.diff_id, "string");
  assert.equal(body.vector_cosine_distance, null);
  assert.deepEqual(body.rfc6902_patches, [
    { op: "replace", path: "/nullEmb", old_value: "a", new_value: "b" },
  ]);
});

test("branches & timeline: returns branch list, full timeline with prompt_input + memory_blob_json, and 404", async () => {
  const agent = await prisma.agent.create({ data: { modelName: "diff-test" } });
  const branch = await prisma.branch.create({
    data: { name: `timeline-test-${run}`, lockedPrngSeed: 77n },
  });

  const commitRes = await post("/steps/commit", {
    branch_id: branch.branchId,
    lamport_tick: 1,
    agent_id: agent.agentId,
    prompt_input: "inspect module",
    llm_output: "module looks clean",
    token_cost: 0.005,
    state_blob: { run, step: 1, files: ["app.ts"] },
    embedding: makeEmbedding(3),
    io_logs: [],
    ast_metrics: { net_loc_delta: 4, dead_ast_nodes: 0, files_created_delta: 0, gate_passed: true },
  });
  assert.equal(commitRes.status, 201);

  const branchesRes = await fetch(`${base}/branches`);
  assert.equal(branchesRes.status, 200);
  const branchList = (await branchesRes.json()) as Array<{ branch_id: string; name: string }>;
  assert.ok(branchList.some((b) => b.branch_id === branch.branchId));

  const timelineRes = await fetch(`${base}/branches/${branch.branchId}/timeline`);
  assert.equal(timelineRes.status, 200);
  const timeline = (await timelineRes.json()) as {
    branch_info: { branch_id: string; locked_prng_seed: string };
    nodes: Array<{ lamport_tick: number; gate_passed: boolean }>;
    edges: unknown[];
    snapshots_by_tick: Record<
      string,
      {
        state_hash: string;
        llm_output: string;
        prompt_input?: string;
        memory_blob_json?: unknown;
      }
    >;
  };

  assert.equal(timeline.branch_info.branch_id, branch.branchId);
  assert.equal(timeline.branch_info.locked_prng_seed, "77");
  assert.equal(timeline.nodes.length, 1);
  assert.equal(timeline.nodes[0]?.lamport_tick, 1);
  assert.equal(timeline.edges.length, 0);
  assert.equal(timeline.snapshots_by_tick["1"]?.prompt_input, "inspect module");
  assert.equal(timeline.snapshots_by_tick["1"]?.llm_output, "module looks clean");
  assert.deepEqual(timeline.snapshots_by_tick["1"]?.memory_blob_json, {
    run,
    step: 1,
    files: ["app.ts"],
  });

  const missingTimeline = await fetch(`${base}/branches/no-such-branch/timeline`);
  assert.equal(missingTimeline.status, 404);
  const missingEvents = await fetch(`${base}/branches/no-such-branch/events`);
  assert.equal(missingEvents.status, 404);
});
