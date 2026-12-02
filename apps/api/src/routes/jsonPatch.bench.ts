import { performance } from "node:perf_hooks";
import { computePatches } from "./jsonPatch.js";

function buildPayload(mutateTwoPercent: boolean): Record<string, unknown> {
  const entries: Array<Record<string, unknown>> = [];
  // ~2,450 entries x ~430 bytes ≈ 1.0 MB serialized JSON
  for (let i = 0; i < 2450; i++) {
    const shouldMutate = mutateTwoPercent && i % 50 === 0; // 2% of entries
    entries.push({
      id: i,
      name: `agent-step-${i}`,
      active: shouldMutate ? false : true,
      metrics: {
        tokens: shouldMutate ? i * 11 + 1 : i * 11,
        latencyMs: 12.5 + (i % 17),
        nested: {
          tag: `tag-${i % 25}`,
          flag: i % 3 === 0,
          notes: "abcdefghijklmnopqrstuvwxyz0123456789_payload_padding_segment_0123456789",
        },
      },
      history: [
        `tick-${i}-a-padding-text-to-reach-one-megabyte-payload-size-cleanly`,
        `tick-${i}-b-padding-text-to-reach-one-megabyte-payload-size-cleanly`,
        shouldMutate
          ? `tick-${i}-c-mutated-value-for-two-percent-diff-benchmark`
          : `tick-${i}-c-padding-text-to-reach-one-megabyte-payload-size-cleanly`,
      ],
    });
  }

  return {
    version: 1,
    branch: "main",
    metadata: {
      model: "chronosync-bench",
      description: "1MB benchmark fixture with nested objects and arrays",
    },
    entries,
  };
}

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
