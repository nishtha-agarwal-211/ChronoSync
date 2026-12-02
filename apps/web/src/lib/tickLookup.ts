import type { TimelineNode, TimelineSnapshot } from "../types/timeline";

export interface TickEntry {
  node?: TimelineNode;
  snapshot?: TimelineSnapshot;
}

export interface TickDetails {
  lamport_tick: number;
  agent_id: string;
  state_hash: string;
  token_cost: number | "";
  gate_passed: string;
  llm_output: string;
  node?: TimelineNode;
  snapshot?: TimelineSnapshot;
}

export function buildTickMap(
  timelineNodes: TimelineNode[],
  snapshotsByTick: Record<string | number, TimelineSnapshot> | undefined,
  primaryBranchId: string
): Map<number, TickEntry> {
  const map = new Map<number, TickEntry>();

  for (const node of timelineNodes) {
    const existing = map.get(node.lamport_tick);
    if (!existing?.node || node.branch_id === primaryBranchId) {
      map.set(node.lamport_tick, {
        ...existing,
        node,
      });
    }
  }

  if (snapshotsByTick) {
    for (const [key, snap] of Object.entries(snapshotsByTick)) {
      const tick = Number(key);
      if (!Number.isNaN(tick)) {
        const existing = map.get(tick);
        map.set(tick, {
          ...existing,
          snapshot: snap,
        });
      }
    }
  }

  return map;
}

export function getTickDetails(
  tickMap: Map<number, TickEntry>,
  selectedTick: number
): TickDetails {
  const entry = tickMap.get(selectedTick);
  const node = entry?.node;
  const snapshot = entry?.snapshot;

  return {
    lamport_tick: node?.lamport_tick ?? selectedTick,
    agent_id: node?.agent_id ?? "",
    state_hash: node?.state_hash ?? snapshot?.state_hash ?? "",
    token_cost: node?.token_cost !== undefined ? node.token_cost : "",
    gate_passed: node !== undefined ? String(node.gate_passed) : "",
    llm_output: snapshot?.llm_output ?? "",
    node,
    snapshot,
  };
}
