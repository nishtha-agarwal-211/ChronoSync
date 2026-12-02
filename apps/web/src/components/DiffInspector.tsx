"use client";

import React, { useState, useEffect, useMemo } from "react";
import { DiffEditor } from "@monaco-editor/react";
import {
  TimelineNode,
  TimelineSnapshot,
  TimelineResponse,
} from "@/types/timeline";
import {
  compareStates,
  CompareSource,
  Rfc6902Patch,
} from "@/lib/compareStates";
import mockTimeline from "@/mocks/timeline.json";

export interface DiffInspectorProps {
  timeline?: TimelineResponse;
  nodes?: TimelineNode[];
  snapshots_by_tick?: Record<string | number, TimelineSnapshot>;
  selectedTick?: number;
  initialLeftTick?: number;
  initialRightTick?: number;
  leftStateHash?: string;
  rightStateHash?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractStateBlob(snap: TimelineSnapshot | undefined): unknown {
  if (!snap) return undefined;
  if (snap.memory_blob_json !== undefined) {
    return snap.memory_blob_json;
  }
  if (typeof snap.llm_output === "string" && snap.llm_output.length > 0) {
    try {
      const parsed = JSON.parse(snap.llm_output);
      if (isPlainObject(parsed) || Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Legacy text-only fixture fallback
    }
    return { llm_output: snap.llm_output };
  }
  return undefined;
}

function formatStateBlob(blob: unknown): string {
  if (blob === undefined) return "";
  try {
    return JSON.stringify(blob, null, 2);
  } catch {
    return String(blob);
  }
}

function getSnapshot(
  tick: number,
  snapshotsByTick?: Record<string | number, TimelineSnapshot>
): TimelineSnapshot | undefined {
  if (snapshotsByTick) {
    return snapshotsByTick[tick] ?? snapshotsByTick[String(tick)];
  }
  const mockSnaps = mockTimeline.snapshots_by_tick as Record<
    string,
    TimelineSnapshot
  >;
  if (mockSnaps) {
    return mockSnaps[String(tick)] ?? mockSnaps[tick];
  }
  return undefined;
}

function getStateHash(
  tick: number,
  snapshotsByTick?: Record<string | number, TimelineSnapshot>,
  nodes?: TimelineNode[],
  primaryBranchId: string = "main"
): string {
  const snap = getSnapshot(tick, snapshotsByTick);
  if (snap?.state_hash) return snap.state_hash;
  const node =
    nodes?.find(
      (n) => n.branch_id === primaryBranchId && n.lamport_tick === tick
    ) ?? nodes?.find((n) => n.lamport_tick === tick);
  if (node?.state_hash) return node.state_hash;
  if (!snapshotsByTick) {
    const mockNode = (mockTimeline.nodes as TimelineNode[])?.find(
      (n) => n.branch_id === primaryBranchId && n.lamport_tick === tick
    );
    if (mockNode?.state_hash) return mockNode.state_hash;
  }
  return `hash-${tick}`;
}

function getStateBlobByTick(
  tick: number,
  snapshotsByTick?: Record<string | number, TimelineSnapshot>
): unknown {
  return extractStateBlob(getSnapshot(tick, snapshotsByTick));
}

function getStateBlobByHash(
  stateHash: string,
  snapshotsByTick?: Record<string | number, TimelineSnapshot>,
  nodes?: TimelineNode[]
): unknown {
  const findInSnapshots = (
    snaps?: Record<string | number, TimelineSnapshot>
  ): unknown => {
    if (!snaps) return undefined;
    for (const snap of Object.values(snaps)) {
      if (snap?.state_hash === stateHash) {
        const blob = extractStateBlob(snap);
        if (blob !== undefined) return blob;
      }
    }
    return undefined;
  };

  const fromProvided = findInSnapshots(snapshotsByTick);
  if (fromProvided !== undefined) return fromProvided;

  const matchingNode = nodes?.find((n) => n.state_hash === stateHash);
  if (matchingNode) {
    const byTick = getStateBlobByTick(
      matchingNode.lamport_tick,
      snapshotsByTick
    );
    if (byTick !== undefined) return byTick;
  }

  if (!snapshotsByTick) {
    return findInSnapshots(
      mockTimeline.snapshots_by_tick as Record<string, TimelineSnapshot>
    );
  }

  return undefined;
}

export default function DiffInspector({
  timeline,
  nodes,
  snapshots_by_tick,
  initialLeftTick,
  initialRightTick,
  leftStateHash,
  rightStateHash,
}: DiffInspectorProps) {
  const allNodes = useMemo(
    () => nodes ?? timeline?.nodes ?? (mockTimeline.nodes as TimelineNode[]),
    [nodes, timeline]
  );
  const snapshots = snapshots_by_tick ?? timeline?.snapshots_by_tick;
  const primaryBranchId = timeline?.branch_info?.branch_id || "main";

  const mainTicks = useMemo(() => {
    const primaryNodes = allNodes.filter(
      (n) => n.branch_id === primaryBranchId
    );
    const sourceNodes = primaryNodes.length > 0 ? primaryNodes : allNodes;
    const ticks = Array.from(
      new Set(sourceNodes.map((n) => n.lamport_tick))
    ).sort((a, b) => a - b);
    return ticks.length > 0 ? ticks : [0];
  }, [allNodes, primaryBranchId]);

  const defaultLeft = initialLeftTick ?? mainTicks[0] ?? 0;
  const defaultRight =
    initialRightTick ??
    (mainTicks.length > 1 ? mainTicks[1] : mainTicks[0] ?? 0);

  const [leftTick, setLeftTick] = useState<number>(defaultLeft);
  const [rightTick, setRightTick] = useState<number>(defaultRight);
  const [overrideLeftHash, setOverrideLeftHash] = useState<string | undefined>(
    leftStateHash
  );
  const [overrideRightHash, setOverrideRightHash] = useState<
    string | undefined
  >(rightStateHash);

  const [comparedLeftText, setComparedLeftText] = useState<string>(() =>
    formatStateBlob(
      leftStateHash !== undefined
        ? getStateBlobByHash(leftStateHash, snapshots, allNodes)
        : getStateBlobByTick(defaultLeft, snapshots)
    )
  );
  const [comparedRightText, setComparedRightText] = useState<string>(() =>
    formatStateBlob(
      rightStateHash !== undefined
        ? getStateBlobByHash(rightStateHash, snapshots, allNodes)
        : getStateBlobByTick(defaultRight, snapshots)
    )
  );
  const [distance, setDistance] = useState<number | null>(null);
  const [compareSource, setCompareSource] = useState<CompareSource>("offline");
  const [patches, setPatches] = useState<Rfc6902Patch[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [diffMs, setDiffMs] = useState<number | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);

  const doCompareBlobs = async (
    lHash: string,
    rHash: string,
    lBlob: unknown,
    rBlob: unknown
  ) => {
    const start = typeof performance !== "undefined" ? performance.now() : 0;
    setIsLoading(true);
    setCompareError(null);
    try {
      setComparedLeftText(formatStateBlob(lBlob));
      setComparedRightText(formatStateBlob(rBlob));

      const result = await compareStates(lHash, rHash, {
        leftState: lBlob,
        rightState: rBlob,
      });
      setDistance(result.vector_cosine_distance);
      setPatches(result.rfc6902_patches);
      setCompareSource(result.source);
      if (typeof performance !== "undefined") {
        setDiffMs(performance.now() - start);
      }
    } catch (err) {
      setCompareError(
        err instanceof Error ? err.message : "Failed to compare states."
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    setOverrideLeftHash(leftStateHash);
    setOverrideRightHash(rightStateHash);

    let nextLeftTick = leftTick;
    let nextRightTick = rightTick;

    if (!mainTicks.includes(nextLeftTick)) {
      nextLeftTick = mainTicks[0] ?? 0;
      setLeftTick(nextLeftTick);
    }
    if (!mainTicks.includes(nextRightTick)) {
      nextRightTick = mainTicks.length > 1 ? mainTicks[1] : mainTicks[0] ?? 0;
      setRightTick(nextRightTick);
    }

    if (leftStateHash !== undefined) {
      const lNode = allNodes.find(
        (n) => n.branch_id === primaryBranchId && n.state_hash === leftStateHash
      );
      if (lNode && mainTicks.includes(lNode.lamport_tick)) {
        nextLeftTick = lNode.lamport_tick;
        setLeftTick(lNode.lamport_tick);
      }
    }
    if (rightStateHash !== undefined) {
      const rNode = allNodes.find(
        (n) =>
          n.branch_id === primaryBranchId && n.state_hash === rightStateHash
      );
      if (rNode && mainTicks.includes(rNode.lamport_tick)) {
        nextRightTick = rNode.lamport_tick;
        setRightTick(rNode.lamport_tick);
      }
    }

    const lHash =
      leftStateHash ??
      getStateHash(nextLeftTick, snapshots, allNodes, primaryBranchId);
    const rHash =
      rightStateHash ??
      getStateHash(nextRightTick, snapshots, allNodes, primaryBranchId);
    const lBlob =
      leftStateHash !== undefined
        ? getStateBlobByHash(leftStateHash, snapshots, allNodes)
        : getStateBlobByTick(nextLeftTick, snapshots);
    const rBlob =
      rightStateHash !== undefined
        ? getStateBlobByHash(rightStateHash, snapshots, allNodes)
        : getStateBlobByTick(nextRightTick, snapshots);

    doCompareBlobs(lHash, rHash, lBlob, rBlob);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftStateHash, rightStateHash, timeline]);

  const handleCompare = () => {
    const lHash =
      overrideLeftHash ??
      getStateHash(leftTick, snapshots, allNodes, primaryBranchId);
    const rHash =
      overrideRightHash ??
      getStateHash(rightTick, snapshots, allNodes, primaryBranchId);
    const lBlob =
      overrideLeftHash !== undefined
        ? getStateBlobByHash(overrideLeftHash, snapshots, allNodes)
        : getStateBlobByTick(leftTick, snapshots);
    const rBlob =
      overrideRightHash !== undefined
        ? getStateBlobByHash(overrideRightHash, snapshots, allNodes)
        : getStateBlobByTick(rightTick, snapshots);
    doCompareBlobs(lHash, rHash, lBlob, rBlob);
  };

  return (
    <div
      data-testid="diff-inspector"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        borderTop: "1px solid #e2e8f0",
        paddingTop: 16,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <h3
          style={{
            fontSize: "16px",
            fontWeight: 700,
            margin: 0,
            color: "#0f172a",
          }}
        >
          Diff Inspector
        </h3>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span
            data-testid="diff-source-badge"
            style={{
              fontSize: "11px",
              fontWeight: 600,
              padding: "2px 6px",
              borderRadius: "9999px",
              backgroundColor:
                compareSource === "api" ? "#dcfce7" : "#f1f5f9",
              color: compareSource === "api" ? "#166534" : "#475569",
              border:
                compareSource === "api"
                  ? "1px solid #86efac"
                  : "1px solid #cbd5e1",
            }}
          >
            {compareSource === "api" ? "Live API" : "Offline"}
          </span>
          {diffMs !== null && (
            <span
              data-testid="diff-latency"
              style={{
                fontSize: "12px",
                fontWeight: 600,
                fontFamily: "monospace",
                color: diffMs < 50 ? "#166534" : "#92400e",
                backgroundColor: diffMs < 50 ? "#dcfce7" : "#fef3c7",
                padding: "2px 6px",
                borderRadius: "4px",
              }}
            >
              Diff: {diffMs.toFixed(1)} ms
            </span>
          )}
        </div>
      </div>

      {/* Two selects (left tick, right tick) listing branch ticks, plus Compare button */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", gap: 8 }}>
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
            <label
              htmlFor="diff-left-tick"
              style={{ fontSize: "12px", fontWeight: 600, color: "#475569" }}
            >
              Left Tick
            </label>
            <select
              id="diff-left-tick"
              aria-label="Left tick"
              data-testid="diff-left-tick"
              value={leftTick}
              onChange={(e) => {
                setOverrideLeftHash(undefined);
                setLeftTick(Number(e.target.value));
              }}
              style={{
                padding: "6px 8px",
                borderRadius: "6px",
                border: "1px solid #cbd5e1",
                fontSize: "13px",
                backgroundColor: "#ffffff",
                color: "#1f2937",
                width: "100%",
                boxSizing: "border-box",
              }}
            >
              {mainTicks.map((t) => (
                <option key={`left-${t}`} value={t}>
                  Tick {t}
                </option>
              ))}
            </select>
          </div>

          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
            <label
              htmlFor="diff-right-tick"
              style={{ fontSize: "12px", fontWeight: 600, color: "#475569" }}
            >
              Right Tick
            </label>
            <select
              id="diff-right-tick"
              aria-label="Right tick"
              data-testid="diff-right-tick"
              value={rightTick}
              onChange={(e) => {
                setOverrideRightHash(undefined);
                setRightTick(Number(e.target.value));
              }}
              style={{
                padding: "6px 8px",
                borderRadius: "6px",
                border: "1px solid #cbd5e1",
                fontSize: "13px",
                backgroundColor: "#ffffff",
                color: "#1f2937",
                width: "100%",
                boxSizing: "border-box",
              }}
            >
              {mainTicks.map((t) => (
                <option key={`right-${t}`} value={t}>
                  Tick {t}
                </option>
              ))}
            </select>
          </div>
        </div>

        <button
          type="button"
          onClick={handleCompare}
          disabled={isLoading}
          aria-label="Compare"
          data-testid="diff-compare-button"
          style={{
            padding: "8px 14px",
            backgroundColor: "#2563eb",
            color: "#ffffff",
            border: "none",
            borderRadius: "6px",
            fontSize: "13px",
            fontWeight: 600,
            cursor: isLoading ? "not-allowed" : "pointer",
            opacity: isLoading ? 0.7 : 1,
            width: "100%",
          }}
        >
          {isLoading ? "Comparing..." : "Compare"}
        </button>
        {isLoading && (
          <div
            data-testid="diff-loading"
            style={{
              fontSize: "12px",
              color: "#475569",
              fontWeight: 500,
            }}
          >
            Comparing snapshots...
          </div>
        )}
        {compareError && (
          <div
            role="alert"
            data-testid="diff-error"
            style={{
              fontSize: "13px",
              color: "#dc2626",
              fontWeight: 500,
            }}
          >
            {compareError}
          </div>
        )}
      </div>

      {/* Monaco DiffEditor showing two snapshots' memory_blob_json side by side */}
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <strong style={{ fontSize: "13px", color: "#475569" }}>
          State Snapshot Diff (memory_blob_json):
        </strong>
        <div
          data-testid="diff-editor-container"
          style={{
            border: "1px solid #cbd5e1",
            borderRadius: "6px",
            overflow: "hidden",
            height: "180px",
            backgroundColor: "#ffffff",
          }}
        >
          <DiffEditor
            height="180px"
            language="json"
            original={comparedLeftText}
            modified={comparedRightText}
            options={{
              renderSideBySide: true,
              readOnly: true,
              minimap: { enabled: false },
              lineNumbers: "on",
              scrollBeyondLastLine: false,
              wordWrap: "on",
              automaticLayout: true,
              fontSize: 12,
            }}
          />
        </div>
      </div>

      {/* Patch list below it: op, path, old_value, new_value */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <strong style={{ fontSize: "13px", color: "#475569" }}>
          RFC 6902 Patches ({patches.length}):
        </strong>
        <div
          data-testid="patch-list"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 8,
            maxHeight: "220px",
            overflowY: "auto",
          }}
        >
          {patches.length === 0 ? (
            <div
              data-testid="empty-patches"
              style={{
                fontSize: "12px",
                color: "#64748b",
                fontStyle: "italic",
                padding: "4px 0",
              }}
            >
              No patches (identical states)
            </div>
          ) : (
            patches.map((patch, idx) => (
              <div
                key={`${patch.op}-${patch.path}-${idx}`}
                data-testid="patch-item"
                style={{
                  padding: "8px 10px",
                  backgroundColor: "#ffffff",
                  border: "1px solid #cbd5e1",
                  borderRadius: "6px",
                  fontSize: "12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  boxShadow: "0 1px 2px rgba(0,0,0,0.05)",
                }}
              >
                <div>
                  <strong style={{ color: "#475569" }}>op:</strong>{" "}
                  <span
                    data-testid="patch-op"
                    style={{
                      fontWeight: 600,
                      color:
                        patch.op === "add"
                          ? "#16a34a"
                          : patch.op === "remove"
                          ? "#dc2626"
                          : "#2563eb",
                    }}
                  >
                    {patch.op}
                  </span>
                </div>
                <div>
                  <strong style={{ color: "#475569" }}>path:</strong>{" "}
                  <code
                    data-testid="patch-path"
                    style={{
                      backgroundColor: "#f1f5f9",
                      padding: "1px 4px",
                      borderRadius: "3px",
                      fontFamily: "monospace",
                      fontSize: "11px",
                    }}
                  >
                    {patch.path}
                  </code>
                </div>
                <div>
                  <strong style={{ color: "#475569" }}>old_value:</strong>{" "}
                  <span
                    data-testid="patch-old-value"
                    style={{ fontFamily: "monospace", fontSize: "11px" }}
                  >
                    {patch.old_value !== undefined
                      ? typeof patch.old_value === "object"
                        ? JSON.stringify(patch.old_value)
                        : String(patch.old_value)
                      : ""}
                  </span>
                </div>
                <div>
                  <strong style={{ color: "#475569" }}>new_value:</strong>{" "}
                  <span
                    data-testid="patch-new-value"
                    style={{ fontFamily: "monospace", fontSize: "11px" }}
                  >
                    {patch.new_value !== undefined
                      ? typeof patch.new_value === "object"
                        ? JSON.stringify(patch.new_value)
                        : String(patch.new_value)
                      : ""}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Semantic drift gauge: a horizontal bar filled to distance, or "Distance unavailable" */}
      <div
        data-testid="semantic-drift-gauge"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 6,
          marginTop: 4,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <strong style={{ fontSize: "13px", color: "#475569" }}>
            Semantic Drift:
          </strong>
          <span
            data-testid="semantic-drift-label"
            style={{
              fontSize: "13px",
              fontWeight: 700,
              fontFamily: "monospace",
              color: distance === null ? "#64748b" : "#0f172a",
            }}
          >
            {distance === null ? "Distance unavailable" : distance.toFixed(2)}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Semantic drift gauge"
          aria-valuenow={distance ?? 0}
          aria-valuemin={0}
          aria-valuemax={1}
          style={{
            width: "100%",
            height: "10px",
            backgroundColor: "#e2e8f0",
            borderRadius: "9999px",
            overflow: "hidden",
            boxSizing: "border-box",
          }}
        >
          <div
            data-testid="semantic-drift-bar"
            style={{
              height: "100%",
              width:
                distance === null
                  ? "0%"
                  : `${Math.min(100, Math.max(0, distance * 100))}%`,
              backgroundColor:
                distance === null
                  ? "#94a3b8"
                  : distance > 0.7
                  ? "#ef4444"
                  : distance > 0.3
                  ? "#f59e0b"
                  : "#2563eb",
              borderRadius: "9999px",
              transition: "width 0.3s ease",
            }}
          />
        </div>
      </div>
    </div>
  );
}
