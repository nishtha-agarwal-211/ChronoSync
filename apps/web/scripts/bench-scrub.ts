import { performance } from "node:perf_hooks";
import { buildTickMap, getTickDetails } from "../src/lib/tickLookup";
import type { TimelineNode, TimelineSnapshot } from "../src/types/timeline";

const NODE_COUNT = 1000;
const LOOKUPS = 10000;

const nodes: TimelineNode[] = [];
const snapshotsByTick: Record<string, TimelineSnapshot> = {};

for (let i = 0; i < NODE_COUNT; i++) {
  const hash = `hash-${String(i).padStart(6, "0")}`;
  nodes.push({
    node_id: `node-main-${i}`,
    branch_id: "main",
    lamport_tick: i,
    agent_id: `agent-${i % 4}`,
    state_hash: hash,
    token_cost: 100 + i,
    is_cached_cow: i < 500,
    gate_passed: i !== 500,
  });
  snapshotsByTick[String(i)] = {
    state_hash: hash,
    llm_output: `Output payload for tick ${i}`,
  };
}

const mapBuildStart = performance.now();
const tickMap = buildTickMap(nodes, snapshotsByTick, "main");
const mapBuildMs = performance.now() - mapBuildStart;

// Deterministic pseudo-random sequence of 10,000 tick lookups
const randomTicks: number[] = new Array(LOOKUPS);
let seed = 1337;
for (let i = 0; i < LOOKUPS; i++) {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  randomTicks[i] = seed % NODE_COUNT;
}

const durations: number[] = new Array(LOOKUPS);
let checksum = 0;

for (let i = 0; i < LOOKUPS; i++) {
  const tick = randomTicks[i] ?? 0;
  const t0 = performance.now();
  const details = getTickDetails(tickMap, tick);
  const elapsed = performance.now() - t0;
  durations[i] = elapsed;
  checksum += details.lamport_tick;
}

const sum = durations.reduce((acc, v) => acc + v, 0);
const avg = sum / LOOKUPS;
const sorted = [...durations].sort((a, b) => a - b);
const p95 =
  sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)] ?? 0;
const max = sorted[sorted.length - 1] ?? 0;

console.log(
  `TickMap built for ${NODE_COUNT} nodes/snapshots in ${mapBuildMs.toFixed(3)} ms (checksum=${checksum})`
);
console.log(
  `Scrub lookup (${LOOKUPS} random lookups): avg=${avg.toFixed(6)} ms, p95=${p95.toFixed(6)} ms, max=${max.toFixed(6)} ms`
);
