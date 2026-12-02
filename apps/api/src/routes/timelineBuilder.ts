export interface BranchRecordInput {
  branchId: string;
  name: string | null;
  parentBranchId: string | null;
  forkLamportTick: number | null;
  lockedPrngSeed: bigint | number | string;
}

export interface SerializedBranchInfo {
  branch_id: string;
  name: string;
  parent_branch_id: string | null;
  fork_lamport_tick: number | null;
  locked_prng_seed: string;
}

export interface TimelineStepInput {
  branchId: string;
  lamportTick: number;
  isCachedCow: boolean;
  node: {
    nodeId: string;
    agentId: string;
    stateHash: string;
    promptInput?: string;
    llmOutput: string;
    tokenCost: number | { toNumber(): number };
    guardrail?: { gatePassed: boolean } | null;
    snapshot?: { memoryBlobJson: unknown } | null;
  };
}

export interface BuiltTimelineNode {
  node_id: string;
  branch_id: string;
  lamport_tick: number;
  agent_id: string;
  state_hash: string;
  token_cost: number;
  is_cached_cow: boolean;
  gate_passed: boolean;
}

export interface BuiltTimelineEdge {
  id: string;
  source: string;
  target: string;
}

export interface BuiltSnapshotEntry {
  state_hash: string;
  llm_output: string;
  prompt_input?: string;
  memory_blob_json?: unknown;
}

function toNumberCost(value: number | { toNumber(): number }): number {
  return typeof value === "number" ? value : value.toNumber();
}

export function serializeBranchInfo(
  branch: BranchRecordInput
): SerializedBranchInfo {
  return {
    branch_id: branch.branchId,
    name: branch.name ?? "",
    parent_branch_id: branch.parentBranchId,
    fork_lamport_tick: branch.forkLamportTick,
    locked_prng_seed: branch.lockedPrngSeed.toString(),
  };
}

export function buildNodes(steps: TimelineStepInput[]): BuiltTimelineNode[] {
  const ordered = [...steps].sort((a, b) => a.lamportTick - b.lamportTick);
  return ordered.map((step) => ({
    node_id: step.node.nodeId,
    branch_id: step.branchId,
    lamport_tick: step.lamportTick,
    agent_id: step.node.agentId,
    state_hash: step.node.stateHash,
    token_cost: toNumberCost(step.node.tokenCost),
    is_cached_cow: step.isCachedCow,
    gate_passed: step.node.guardrail ? step.node.guardrail.gatePassed : true,
  }));
}

export function buildEdges(nodes: BuiltTimelineNode[]): BuiltTimelineEdge[] {
  const edges: BuiltTimelineEdge[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const current = nodes[i];
    const next = nodes[i + 1];
    if (current && next) {
      edges.push({
        id: `edge-${current.node_id}-${next.node_id}`,
        source: current.node_id,
        target: next.node_id,
      });
    }
  }
  return edges;
}

export function buildSnapshotsByTick(
  steps: TimelineStepInput[]
): Record<string, BuiltSnapshotEntry> {
  const ordered = [...steps].sort((a, b) => a.lamportTick - b.lamportTick);
  const snapshots_by_tick: Record<string, BuiltSnapshotEntry> = {};
  for (const step of ordered) {
    snapshots_by_tick[String(step.lamportTick)] = {
      state_hash: step.node.stateHash,
      llm_output: step.node.llmOutput,
      ...(step.node.promptInput !== undefined
        ? { prompt_input: step.node.promptInput }
        : {}),
      ...(step.node.snapshot?.memoryBlobJson !== undefined
        ? { memory_blob_json: step.node.snapshot.memoryBlobJson }
        : {}),
    };
  }
  return snapshots_by_tick;
}
