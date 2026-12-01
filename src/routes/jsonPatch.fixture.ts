export function buildPayload(mutateTwoPercent: boolean): Record<string, unknown> {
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
