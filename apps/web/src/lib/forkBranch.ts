import { fetchWithTimeout } from "./fetchWithTimeout";

export interface ForkBranchRequest {
  parent_branch_id: string;
  new_branch_name?: string;
  fork_lamport_tick: number;
  locked_prng_seed?: number | string;
  edited_prompt?: string;
  edited_state?: Record<string, unknown>;
}

export type ForkRequestBody = ForkBranchRequest;

export interface ForkBranchResponse {
  new_branch_id: string;
  cached_steps_copied: number;
  replay_token_cost: number;
  source?: "api" | "mock";
  fallback_reason?: string;
}

export type ForkResponseBody = ForkBranchResponse;

interface ApiForkPayload {
  parent_branch_id: string;
  fork_lamport_tick: number;
  locked_prng_seed: number | string;
  new_branch_name?: string;
  edited_prompt?: string;
  edited_state?: Record<string, unknown>;
}

function buildMockForkResponse(
  body: ForkBranchRequest,
  fallbackReason?: string
): ForkBranchResponse {
  return {
    new_branch_id: body.new_branch_name?.trim() || `branch-${Date.now()}`,
    cached_steps_copied: body.fork_lamport_tick,
    replay_token_cost: 0.0,
    source: "mock",
    ...(fallbackReason ? { fallback_reason: fallbackReason } : {}),
  };
}

export async function forkBranch(
  body: ForkBranchRequest
): Promise<ForkBranchResponse> {
  if (body.edited_prompt === undefined && body.edited_state === undefined) {
    throw new Error("A fork requires either edited_prompt or edited_state.");
  }

  if (typeof window === "undefined") {
    return buildMockForkResponse(body, "SSR environment");
  }

  const payload: ApiForkPayload = {
    parent_branch_id: body.parent_branch_id || "main",
    fork_lamport_tick: body.fork_lamport_tick,
    locked_prng_seed: body.locked_prng_seed ?? 1337,
  };

  if (body.new_branch_name && body.new_branch_name.trim().length > 0) {
    payload.new_branch_name = body.new_branch_name.trim();
  }
  if (body.edited_prompt !== undefined) {
    payload.edited_prompt = body.edited_prompt;
  }
  if (body.edited_state !== undefined) {
    payload.edited_state = body.edited_state;
  }

  try {
    const res = await fetchWithTimeout("/api/branches/fork", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      let reason = `API returned ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: string };
        if (errJson?.error) {
          reason = `${reason} (${errJson.error})`;
        }
      } catch {
        // Ignore JSON parse errors on error body
      }
      return buildMockForkResponse(body, reason);
    }

    const data = (await res.json()) as Partial<ForkBranchResponse>;
    if (
      typeof data?.new_branch_id !== "string" ||
      typeof data?.cached_steps_copied !== "number"
    ) {
      return buildMockForkResponse(body, "Invalid API response shape");
    }

    return {
      new_branch_id: data.new_branch_id,
      cached_steps_copied: data.cached_steps_copied,
      replay_token_cost:
        typeof data.replay_token_cost === "number" ? data.replay_token_cost : 0.0,
      source: "api",
    };
  } catch (err) {
    const reason =
      err instanceof Error ? err.message : "Network request failed";
    return buildMockForkResponse(body, reason);
  }
}
