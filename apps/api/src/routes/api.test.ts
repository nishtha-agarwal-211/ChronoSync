import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { app } from "../app.js";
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
