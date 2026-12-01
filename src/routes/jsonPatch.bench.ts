import { performance } from "node:perf_hooks";
import { computePatches } from "./jsonPatch.js";

import { buildPayload } from "./jsonPatch.fixture.js";

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1
  );
  return sorted[idx] ?? 0;
}

const left = buildPayload(false);
const right = buildPayload(true);
const leftBytes = Buffer.byteLength(JSON.stringify(left), "utf8");
const rightBytes = Buffer.byteLength(JSON.stringify(right), "utf8");

const timings: number[] = [];
let patchCount = 0;

for (let run = 0; run < 20; run++) {
  const start = performance.now();
  const patches = computePatches(left, right);
  const elapsed = performance.now() - start;
  timings.push(elapsed);
  patchCount = patches.length;
}

const sorted = [...timings].sort((a, b) => a - b);
const min = sorted[0] ?? 0;
const median =
  sorted.length % 2 === 0
    ? ((sorted[sorted.length / 2 - 1] ?? 0) + (sorted[sorted.length / 2] ?? 0)) / 2
    : (sorted[Math.floor(sorted.length / 2)] ?? 0);
const p95 = percentile(sorted, 95);
const max = sorted[sorted.length - 1] ?? 0;

console.log(
  `Payload sizes: left=${(leftBytes / (1024 * 1024)).toFixed(2)} MB (${leftBytes} B), right=${(rightBytes / (1024 * 1024)).toFixed(2)} MB (${rightBytes} B)`
);
console.log(`Patches generated: ${patchCount}`);
console.log(
  `computePatches (20 runs): min=${min.toFixed(2)} ms, median=${median.toFixed(2)} ms, p95=${p95.toFixed(2)} ms, max=${max.toFixed(2)} ms`
);
