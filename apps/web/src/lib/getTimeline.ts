import timelineData from "@/mocks/timeline.json";
import { TimelineResponse } from "@/types/timeline";
import { loadTimeline, saveTimeline } from "@/lib/timelineCache";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";

export type TimelineSource = "live" | "cache" | "mock";

const sourceByTimeline = new WeakMap<TimelineResponse, TimelineSource>();

export function getTimelineSource(
  timeline: TimelineResponse
): TimelineSource | undefined {
  return sourceByTimeline.get(timeline);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidTimelineResponse(value: unknown): value is TimelineResponse {
  if (!isPlainObject(value)) return false;
  return (
    isPlainObject(value.branch_info) &&
    Array.isArray(value.nodes) &&
    Array.isArray(value.edges) &&
    isPlainObject(value.snapshots_by_tick)
  );
}

function getMockBranchTimeline(branchId: string): TimelineResponse | null {
  const mock = timelineData as TimelineResponse;

  if (mock.branch_info?.branch_id === branchId) {
    return mock;
  }

  const branchNodes = mock.nodes.filter((n) => n.branch_id === branchId);
  if (branchNodes.length === 0) {
    return null;
  }

  const nodeIds = new Set(branchNodes.map((n) => n.node_id));
  const branchEdges = mock.edges.filter(
    (e) => nodeIds.has(e.source) && nodeIds.has(e.target)
  );
  const firstTick = Math.min(...branchNodes.map((n) => n.lamport_tick));
  const snapshots: TimelineResponse["snapshots_by_tick"] = {};
  const allSnapshots = Object.values(mock.snapshots_by_tick ?? {});
  for (const node of branchNodes) {
    const snapByHash = allSnapshots.find(
      (s) => s?.state_hash === node.state_hash
    );
    const snap =
      snapByHash ??
      mock.snapshots_by_tick[String(node.lamport_tick)] ??
      mock.snapshots_by_tick[node.lamport_tick];
    if (snap) {
      snapshots[String(node.lamport_tick)] = snap;
    }
  }

  return {
    branch_info: {
      branch_id: branchId,
      name: branchId,
      parent_branch_id: mock.branch_info?.branch_id ?? "main",
      fork_lamport_tick: Number.isFinite(firstTick) ? firstTick : null,
      locked_prng_seed: mock.branch_info?.locked_prng_seed ?? 1337,
    },
    nodes: branchNodes,
    edges: branchEdges,
    snapshots_by_tick: snapshots,
  };
}

export async function getTimeline(branchId: string): Promise<TimelineResponse> {
  const mockMatch = getMockBranchTimeline(branchId);

  if (typeof window === "undefined") {
    if (mockMatch) {
      sourceByTimeline.set(mockMatch, "mock");
      return mockMatch;
    }
    throw new Error(`Branch "${branchId}" not found.`);
  }

  try {
    const res = await fetchWithTimeout(
      `/api/branches/${encodeURIComponent(branchId)}/timeline`
    );
    if (res.ok) {
      const json: unknown = await res.json();
      if (isValidTimelineResponse(json)) {
        try {
          await saveTimeline(branchId, json);
        } catch (saveError) {
          console.warn("Failed to cache live timeline:", saveError);
        }
        sourceByTimeline.set(json, "live");
        return json;
      }
    }
  } catch (fetchError) {
    console.warn("Failed to fetch live timeline, falling back:", fetchError);
  }

  try {
    const cached = await loadTimeline(branchId);
    if (cached && isValidTimelineResponse(cached)) {
      sourceByTimeline.set(cached, "cache");
      return cached;
    }
  } catch (cacheError) {
    console.warn("Failed to load timeline from cache:", cacheError);
  }

  if (mockMatch) {
    sourceByTimeline.set(mockMatch, "mock");
    return mockMatch;
  }

  throw new Error(
    `Branch "${branchId}" could not be loaded from the API, cache, or mock data.`
  );
}
