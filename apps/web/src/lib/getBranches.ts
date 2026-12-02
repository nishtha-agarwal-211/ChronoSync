import mockTimeline from "@/mocks/timeline.json";
import { TimelineResponse } from "@/types/timeline";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";

export interface BranchListItem {
  branch_id: string;
  name: string;
  parent_branch_id: string | null;
  fork_lamport_tick: number | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidBranchListItem(value: unknown): value is BranchListItem {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.branch_id === "string" &&
    value.branch_id.length > 0 &&
    typeof value.name === "string" &&
    (value.parent_branch_id === null ||
      typeof value.parent_branch_id === "string") &&
    (value.fork_lamport_tick === null ||
      typeof value.fork_lamport_tick === "number")
  );
}

export function deriveFallbackBranches(
  timeline?: TimelineResponse
): BranchListItem[] {
  const byId = new Map<string, BranchListItem>();

  const addBranch = (item: BranchListItem) => {
    if (!item.branch_id) return;
    if (!byId.has(item.branch_id)) {
      byId.set(item.branch_id, item);
    }
  };

  if (timeline?.branch_info?.branch_id) {
    addBranch({
      branch_id: timeline.branch_info.branch_id,
      name: timeline.branch_info.name || timeline.branch_info.branch_id,
      parent_branch_id: timeline.branch_info.parent_branch_id ?? null,
      fork_lamport_tick: timeline.branch_info.fork_lamport_tick ?? null,
    });
  }

  for (const node of timeline?.nodes ?? []) {
    if (node.branch_id) {
      addBranch({
        branch_id: node.branch_id,
        name: node.branch_id,
        parent_branch_id: node.branch_id === "main" ? null : "main",
        fork_lamport_tick: null,
      });
    }
  }

  const mock = mockTimeline as TimelineResponse;
  if (mock.branch_info?.branch_id) {
    addBranch({
      branch_id: mock.branch_info.branch_id,
      name: mock.branch_info.name || mock.branch_info.branch_id,
      parent_branch_id: mock.branch_info.parent_branch_id ?? null,
      fork_lamport_tick: mock.branch_info.fork_lamport_tick ?? null,
    });
  }

  for (const node of mock.nodes ?? []) {
    if (node.branch_id) {
      addBranch({
        branch_id: node.branch_id,
        name: node.branch_id,
        parent_branch_id: node.branch_id === "main" ? null : "main",
        fork_lamport_tick: null,
      });
    }
  }

  return Array.from(byId.values());
}

export async function getBranches(
  currentTimeline?: TimelineResponse
): Promise<BranchListItem[]> {
  const fallback = deriveFallbackBranches(currentTimeline);

  if (typeof window === "undefined") {
    return fallback;
  }

  try {
    const res = await fetchWithTimeout("/api/branches");
    if (!res.ok) {
      return fallback;
    }
    const json: unknown = await res.json();
    if (!Array.isArray(json) || !json.every(isValidBranchListItem)) {
      return fallback;
    }
    return json.length > 0 ? json : fallback;
  } catch {
    return fallback;
  }
}
