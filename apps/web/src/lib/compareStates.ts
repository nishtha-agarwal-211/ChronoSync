import { fetchWithTimeout } from "./fetchWithTimeout";
import { computePatches, type Rfc6902Patch } from "./jsonPatch";

export type { Rfc6902Patch } from "./jsonPatch";

export type CompareSource = "api" | "offline";

export interface CompareStatesOptions {
  leftState?: unknown;
  rightState?: unknown;
}

export interface CompareStatesResult {
  diff_id?: string | null;
  vector_cosine_distance: number | null;
  rfc6902_patches: Rfc6902Patch[];
  source: CompareSource;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidPatch(value: unknown): value is Rfc6902Patch {
  if (!isPlainObject(value)) return false;
  return (
    (value.op === "add" || value.op === "remove" || value.op === "replace") &&
    typeof value.path === "string"
  );
}

function isValidCompareApiResponse(value: unknown): value is {
  diff_id?: string | null;
  vector_cosine_distance: number | null;
  rfc6902_patches: Rfc6902Patch[];
} {
  if (!isPlainObject(value)) return false;
  const distValid =
    value.vector_cosine_distance === null ||
    (typeof value.vector_cosine_distance === "number" &&
      Number.isFinite(value.vector_cosine_distance));
  const diffIdValid =
    value.diff_id === undefined ||
    value.diff_id === null ||
    typeof value.diff_id === "string";
  return (
    distValid &&
    diffIdValid &&
    Array.isArray(value.rfc6902_patches) &&
    value.rfc6902_patches.every(isValidPatch)
  );
}

export async function compareStates(
  leftHash: string,
  rightHash: string,
  options?: CompareStatesOptions
): Promise<CompareStatesResult> {
  // Identical-state fast path before any network call.
  if (leftHash === rightHash) {
    return {
      diff_id: null,
      vector_cosine_distance: 0.0,
      rfc6902_patches: [],
      source: "offline",
    };
  }

  if (typeof window !== "undefined") {
    try {
      const res = await fetchWithTimeout("/api/diffs/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          left_state_hash: leftHash,
          right_state_hash: rightHash,
        }),
      });
      if (res.ok) {
        const json: unknown = await res.json();
        if (isValidCompareApiResponse(json)) {
          return {
            diff_id: json.diff_id ?? null,
            vector_cosine_distance: json.vector_cosine_distance,
            rfc6902_patches: json.rfc6902_patches,
            source: "api",
          };
        }
      }
    } catch {
      // Fall back to real offline structural diff when API is unavailable.
    }
  }

  const hasBothBlobs =
    options?.leftState !== undefined && options?.rightState !== undefined;

  return {
    diff_id: null,
    vector_cosine_distance: null,
    rfc6902_patches: hasBothBlobs
      ? computePatches(options.leftState, options.rightState)
      : [],
    source: "offline",
  };
}
