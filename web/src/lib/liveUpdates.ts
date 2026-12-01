export interface TimelineUpdatePayload {
  branch_id: string;
  lamport_tick: number;
}

export function subscribeToTimeline(
  branchId: string,
  onUpdate: (payload?: TimelineUpdatePayload) => void,
  onStatusChange?: (connected: boolean) => void
): () => void {
  if (typeof window === "undefined" || typeof EventSource === "undefined") {
    return () => {};
  }

  let closed = false;
  let source: EventSource;
  try {
    source = new EventSource(
      `/api/branches/${encodeURIComponent(branchId)}/events`
    );
  } catch {
    onStatusChange?.(false);
    return () => {};
  }

  source.onopen = () => {
    if (!closed) {
      onStatusChange?.(true);
    }
  };

  source.addEventListener("timeline-updated", (event) => {
    if (closed) return;
    try {
      const msg = event as MessageEvent<string>;
      const payload =
        typeof msg.data === "string" && msg.data.length > 0
          ? (JSON.parse(msg.data) as TimelineUpdatePayload)
          : undefined;
      onUpdate(payload);
    } catch {
      onUpdate(undefined);
    }
  });

  source.onerror = () => {
    if (!closed) {
      onStatusChange?.(false);
    }
  };

  return () => {
    closed = true;
    onStatusChange?.(false);
    try {
      source.close();
    } catch {
      // Ignore close errors
    }
  };
}
