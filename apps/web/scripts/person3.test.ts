import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compareStates } from "../src/lib/compareStates";
import { forkBranch } from "../src/lib/forkBranch";
import { getExportFilename, importTimelineFile } from "../src/lib/fixture";
import { getBranches } from "../src/lib/getBranches";
import { getTimeline, getTimelineSource } from "../src/lib/getTimeline";
import { buildTickMap, getTickDetails } from "../src/lib/tickLookup";
import ErrorBoundary from "../src/components/ErrorBoundary";
import ForkPanel from "../src/components/ForkPanel";
import DiffInspector from "../src/components/DiffInspector";
import type { TimelineResponse } from "../src/types/timeline";

const webRoot = path.basename(process.cwd()) === "web"
  ? process.cwd()
  : path.resolve(process.cwd(), "apps/web");
const demoFixturePath = path.resolve(
  webRoot,
  "public/samples/demo.chronosync.json"
);
const mockFixturePath = path.resolve(webRoot, "src/mocks/timeline.json");

function loadJson(filePath: string): TimelineResponse {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as TimelineResponse;
}

test("fixture import/export validates demo and mock timelines and rejects malformed inputs", async () => {
  const demoText = fs.readFileSync(demoFixturePath, "utf8");
  const demoFile = new File([demoText], "demo.chronosync.json", {
    type: "application/json",
  });
  const imported = await importTimelineFile(demoFile);
  assert.equal(imported.branch_info.branch_id, "main");
  assert.equal(imported.nodes.filter((n) => n.branch_id === "main").length, 12);
  assert.equal(getExportFilename(imported), "main.chronosync.json");

  const mockText = fs.readFileSync(mockFixturePath, "utf8");
  const mockImported = await importTimelineFile(
    new File([mockText], "timeline.json", { type: "application/json" })
  );
  assert.equal(mockImported.nodes.some((n) => n.branch_id === "fork-1"), true);

  await assert.rejects(
    importTimelineFile(new File(["not-json"], "bad.json")),
    /Invalid JSON file/
  );
  await assert.rejects(
    importTimelineFile(
      new File(
        [JSON.stringify({ branch_info: {}, nodes: [], edges: [] })],
        "incomplete.json"
      )
    ),
    /Invalid timeline fixture/
  );
});

test("scrubbing lookup finds failed gate at T8 and handles missing ticks safely", () => {
  const demo = loadJson(demoFixturePath);
  const tickMap = buildTickMap(demo.nodes, demo.snapshots_by_tick, "main");

  const t8 = getTickDetails(tickMap, 8);
  assert.equal(t8.lamport_tick, 8);
  assert.equal(t8.gate_passed, "false");
  assert.match(t8.llm_output, /guardrail failed/i);
  assert.equal(t8.snapshot?.memory_blob_json !== undefined, true);

  const missing = getTickDetails(tickMap, 999);
  assert.equal(missing.lamport_tick, 999);
  assert.equal(missing.node, undefined);
  assert.equal(missing.snapshot, undefined);
  assert.equal(missing.llm_output, "");
});

test("compareStates fast-paths identical hashes and computes real offline RFC 6902 patches", async () => {
  const identical = await compareStates("hash-a", "hash-a", {
    leftState: { a: 1 },
    rightState: { a: 2 },
  });
  assert.deepEqual(identical, {
    diff_id: null,
    vector_cosine_distance: 0.0,
    rfc6902_patches: [],
    source: "offline",
  });

  const demo = loadJson(demoFixturePath);
  const mainT6 = demo.snapshots_by_tick["6"];
  const forkT6 = demo.snapshots_by_tick["fork-1-6"];
  assert.ok(mainT6 && forkT6);

  const offlineDiff = await compareStates(mainT6.state_hash, forkT6.state_hash, {
    leftState: mainT6.memory_blob_json,
    rightState: forkT6.memory_blob_json,
  });
  assert.equal(offlineDiff.source, "offline");
  assert.equal(offlineDiff.vector_cosine_distance, null);
  assert.deepEqual(offlineDiff.rfc6902_patches, [
    { op: "replace", path: "/branch", old_value: "main", new_value: "fork-1" },
    {
      op: "replace",
      path: "/strategy",
      old_value: "aggressive_rewrite",
      new_value: "scoped_patch",
    },
    { op: "replace", path: "/files_delta", old_value: 4, new_value: 1 },
  ]);
});

test("compareStates uses POST /api/diffs/compare when browser fetch succeeds", async () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origFetch = globalThis.fetch;
  let requestedUrl = "";
  let requestedBody = "";

  (globalThis as { window?: unknown }).window = {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestedUrl = String(input);
    requestedBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify({
        diff_id: "diff-123",
        vector_cosine_distance: 0.14,
        rfc6902_patches: [
          { op: "replace", path: "/step", old_value: 1, new_value: 2 },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const res = await compareStates("h1", "h2", {
      leftState: { step: 1 },
      rightState: { step: 2 },
    });
    assert.equal(requestedUrl, "/api/diffs/compare");
    assert.deepEqual(JSON.parse(requestedBody), {
      left_state_hash: "h1",
      right_state_hash: "h2",
    });
    assert.equal(res.source, "api");
    assert.equal(res.diff_id, "diff-123");
    assert.equal(res.vector_cosine_distance, 0.14);
    assert.equal(res.rfc6902_patches.length, 1);
  } finally {
    globalThis.fetch = origFetch;
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  }
});

test("forkBranch sends edited_prompt or edited_state cleanly and supports API + fallback", async () => {
  await assert.rejects(
    forkBranch({
      parent_branch_id: "main",
      fork_lamport_tick: 6,
    }),
    /requires either edited_prompt or edited_state/
  );

  const origWindow = (globalThis as { window?: unknown }).window;
  const origFetch = globalThis.fetch;
  const sentPayloads: Array<Record<string, unknown>> = [];

  (globalThis as { window?: unknown }).window = {};
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sentPayloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(
      JSON.stringify({
        new_branch_id: "branch-live-1",
        cached_steps_copied: 6,
        replay_token_cost: 0,
      }),
      { status: 201, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const promptRes = await forkBranch({
      parent_branch_id: "main",
      new_branch_name: "prompt-fork",
      fork_lamport_tick: 6,
      locked_prng_seed: 42,
      edited_prompt: "Avoid creating new files",
    });
    assert.equal(promptRes.source, "api");
    assert.equal(sentPayloads[0]?.edited_prompt, "Avoid creating new files");
    assert.equal("edited_state" in (sentPayloads[0] ?? {}), false);

    const stateRes = await forkBranch({
      parent_branch_id: "main",
      new_branch_name: "state-fork",
      fork_lamport_tick: 6,
      locked_prng_seed: 42,
      edited_state: { strategy: "scoped_patch", files_delta: 1 },
    });
    assert.equal(stateRes.source, "api");
    assert.deepEqual(sentPayloads[1]?.edited_state, {
      strategy: "scoped_patch",
      files_delta: 1,
    });
    assert.equal("edited_prompt" in (sentPayloads[1] ?? {}), false);
  } finally {
    globalThis.fetch = origFetch;
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  }
});

test("getTimeline and getBranches handle live, mock fallback, and unknown branch errors", async () => {
  const main = await getTimeline("main");
  assert.equal(getTimelineSource(main), "mock");
  assert.equal(main.branch_info.branch_id, "main");

  const fork = await getTimeline("fork-1");
  assert.equal(getTimelineSource(fork), "mock");
  assert.equal(fork.branch_info.branch_id, "fork-1");
  assert.equal(fork.snapshots_by_tick["6"]?.state_hash, "6d3f2b");

  await assert.rejects(getTimeline("does-not-exist"), /does-not-exist/);

  const branches = await getBranches(main);
  assert.equal(branches.some((b) => b.branch_id === "main"), true);
  assert.equal(branches.some((b) => b.branch_id === "fork-1"), true);
});

test("ForkPanel, DiffInspector, and ErrorBoundary render cleanly", () => {
  const demo = loadJson(demoFixturePath);
  const forkHtml = renderToStaticMarkup(
    React.createElement(ForkPanel, {
      node: demo.nodes[5],
      snapshot: demo.snapshots_by_tick["5"],
      snapshots_by_tick: demo.snapshots_by_tick,
      selectedTick: 5,
    })
  );
  assert.match(forkHtml, /Edit Prompt/);
  assert.match(forkHtml, /Edit State \(JSON\)/);
  assert.match(forkHtml, /Fork from this step/);

  const diffHtml = renderToStaticMarkup(
    React.createElement(DiffInspector, {
      timeline: demo,
      nodes: demo.nodes,
      snapshots_by_tick: demo.snapshots_by_tick,
      selectedTick: 6,
    })
  );
  assert.match(diffHtml, /State Snapshot Diff \(memory_blob_json\):/);
  assert.match(diffHtml, /Distance unavailable/);

  const boundaryHtml = renderToStaticMarkup(
    React.createElement(ErrorBoundary, {
      panelName: "Fork",
      children: React.createElement("div", null, "Healthy panel"),
    })
  );
  assert.match(boundaryHtml, /Healthy panel/);

  const errState = ErrorBoundary.getDerivedStateFromError(
    new Error("Boom in panel")
  );
  assert.equal(errState.hasError, true);
  assert.equal(errState.errorMessage, "Boom in panel");
});
