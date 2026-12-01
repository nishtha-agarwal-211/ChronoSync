"use client";

import React, { useState, useMemo, useEffect, useRef } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  Position,
  type Node,
  type Edge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { TimelineResponse, TimelineNode, TimelineSnapshot } from "@/types/timeline";
import { saveTimeline } from "@/lib/timelineCache";
import {
  getTimeline,
  getTimelineSource,
  type TimelineSource,
} from "@/lib/getTimeline";
import { getBranches, deriveFallbackBranches, type BranchListItem } from "@/lib/getBranches";
import {
  exportTimeline,
  getExportFilename,
  importTimelineFile,
} from "@/lib/fixture";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";
import { subscribeToTimeline } from "@/lib/liveUpdates";
import { buildTickMap, getTickDetails } from "@/lib/tickLookup";
import mockTimeline from "@/mocks/timeline.json";
import ForkPanel from "@/components/ForkPanel";
import DiffInspector from "@/components/DiffInspector";
import ErrorBoundary from "@/components/ErrorBoundary";

export interface TimelineDagProps {
  timeline?: TimelineResponse;
  initialTimeline?: TimelineResponse;
  initialData?: TimelineResponse;
  data?: TimelineResponse;
  branch_info?: TimelineResponse["branch_info"];
  nodes?: TimelineResponse["nodes"];
  edges?: TimelineResponse["edges"];
  snapshots_by_tick?: TimelineResponse["snapshots_by_tick"];
}

function getNodeStyle(
  node: TimelineNode,
  isSelected: boolean = false
): React.CSSProperties {
  const baseStyle: React.CSSProperties = {
    padding: "10px 14px",
    borderRadius: "8px",
    fontSize: "12px",
    fontWeight: 600,
    textAlign: "center",
    whiteSpace: "pre-line",
    width: 120,
    boxShadow: isSelected
      ? "0 0 0 2px #2563eb, 0 4px 6px rgba(0,0,0,0.15)"
      : "0 1px 3px rgba(0,0,0,0.1)",
  };

  const highlightBorder = isSelected ? "4px solid #2563eb" : undefined;

  if (!node.gate_passed) {
    return {
      ...baseStyle,
      background: "#ef4444",
      backgroundColor: "#ef4444",
      color: "#ffffff",
      border: highlightBorder ?? "2px solid #b91c1c",
    };
  }

  if (node.is_cached_cow) {
    return {
      ...baseStyle,
      background: "#9ca3af",
      backgroundColor: "#9ca3af",
      color: "#1f2937",
      border: highlightBorder ?? "2px solid #6b7280",
    };
  }

  return {
    ...baseStyle,
    background: "#ffffff",
    backgroundColor: "#ffffff",
    color: "#1f2937",
    border: highlightBorder ?? "2px solid #cbd5e1",
  };
}

export default function TimelineDag(props: TimelineDagProps) {
  const [selectedTick, setSelectedTick] = useState<number>(0);
  const [resumedTicks, setResumedTicks] = useState<Record<number, boolean>>({});
  const [importError, setImportError] = useState<string | null>(null);
  const [diffLeftNode, setDiffLeftNode] = useState<TimelineNode | null>(null);
  const [diffRightNode, setDiffRightNode] = useState<TimelineNode | null>(null);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [isTimelineLoading, setIsTimelineLoading] = useState<boolean>(true);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [isLiveConnected, setIsLiveConnected] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<"details" | "fork" | "diff">(
    "details"
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrubStartRef = useRef<number | null>(null);

  const initialTimeline =
    props.initialTimeline ??
    props.initialData ??
    props.timeline ??
    props.data ??
    (props.nodes
      ? (props as unknown as TimelineResponse)
      : (mockTimeline as TimelineResponse));

  const [timeline, setTimeline] = useState<TimelineResponse>(initialTimeline);
  const [timelineSource, setTimelineSource] = useState<TimelineSource>("mock");
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    initialTimeline.branch_info?.branch_id || "main"
  );
  const [branches, setBranches] = useState<BranchListItem[]>(() =>
    deriveFallbackBranches(initialTimeline)
  );

  useEffect(() => {
    let isMounted = true;

    async function initTimeline() {
      setIsTimelineLoading(true);
      setTimelineError(null);
      try {
        const data = await getTimeline(selectedBranchId);
        if (!isMounted) return;
        setTimeline(data);
        setTimelineSource(getTimelineSource(data) ?? "mock");
        const ticks = data.nodes.map((n) => n.lamport_tick);
        if (ticks.length > 0) {
          const minLoadedTick = Math.min(...ticks);
          setSelectedTick((prev) => (ticks.includes(prev) ? prev : minLoadedTick));
        }
        const branchList = await getBranches(data);
        if (isMounted) {
          setBranches(branchList);
        }
      } catch (err) {
        if (!isMounted) return;
        setTimelineError(
          err instanceof Error ? err.message : "Failed to load timeline."
        );
      } finally {
        if (isMounted) {
          setIsTimelineLoading(false);
        }
      }
    }

    initTimeline();

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    let refreshInFlight = false;

    const unsubscribe = subscribeToTimeline(
      selectedBranchId,
      async () => {
        if (refreshInFlight) return;
        refreshInFlight = true;
        try {
          const updated = await getTimeline(selectedBranchId);
          if (!isMounted) return;
          setTimeline(updated);
          setTimelineSource(getTimelineSource(updated) ?? "mock");
        } catch {
          // Keep existing timeline on background refresh failure
        } finally {
          refreshInFlight = false;
        }
      },
      (connected) => {
        if (isMounted) {
          setIsLiveConnected(connected);
        }
      }
    );

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [selectedBranchId]);

  useEffect(() => {
    if (scrubStartRef.current !== null && typeof performance !== "undefined") {
      const elapsed = performance.now() - scrubStartRef.current;
      scrubStartRef.current = null;
      setScrubMs(elapsed);
    }
  }, [selectedTick]);

  const timelineNodes = useMemo(
    () => timeline?.nodes ?? props.nodes ?? [],
    [timeline, props.nodes]
  );
  const timelineEdges = useMemo(
    () => timeline?.edges ?? props.edges ?? [],
    [timeline, props.edges]
  );
  const snapshotsByTick =
    timeline?.snapshots_by_tick ?? props.snapshots_by_tick ?? {};

  const primaryBranchId = timeline?.branch_info?.branch_id || selectedBranchId || "main";

  const { minTick, maxTick } = useMemo(() => {
    const primaryNodes = timelineNodes.filter(
      (node) => node.branch_id === primaryBranchId
    );
    const candidateNodes = primaryNodes.length > 0 ? primaryNodes : timelineNodes;
    if (candidateNodes.length === 0) return { minTick: 0, maxTick: 0 };
    const ticks = candidateNodes.map((n) => n.lamport_tick);
    return {
      minTick: Math.min(...ticks),
      maxTick: Math.max(...ticks),
    };
  }, [timelineNodes, primaryBranchId]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;

      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable ||
          target.closest(".monaco-editor")
        ) {
          return;
        }
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        scrubStartRef.current =
          typeof performance !== "undefined" ? performance.now() : null;
        setSelectedTick((prev) => Math.max(minTick, prev - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        scrubStartRef.current =
          typeof performance !== "undefined" ? performance.now() : null;
        setSelectedTick((prev) => Math.min(maxTick, prev + 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        scrubStartRef.current =
          typeof performance !== "undefined" ? performance.now() : null;
        setSelectedTick(minTick);
      } else if (e.key === "End") {
        e.preventDefault();
        scrubStartRef.current =
          typeof performance !== "undefined" ? performance.now() : null;
        setSelectedTick(maxTick);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [minTick, maxTick]);

  const nodes: Node[] = useMemo(() => {
    const TICK_SPACING = 180;
    const START_X = 60;
    const MAIN_Y = 100;
    const FORK_Y = 260;

    return timelineNodes.map((node) => {
      const isPrimary = node.branch_id === primaryBranchId;
      const isSelected = isPrimary && node.lamport_tick === selectedTick;
      const isDiffLeft = diffLeftNode?.node_id === node.node_id;
      const isDiffRight = diffRightNode?.node_id === node.node_id;
      const x = START_X + node.lamport_tick * TICK_SPACING;
      const y = isPrimary ? MAIN_Y : FORK_Y;
      const baseLabel = `T${node.lamport_tick}\n${node.agent_id}`;

      return {
        id: node.node_id,
        position: { x, y },
        data: {
          ...node,
          label:
            isDiffLeft || isDiffRight ? (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <span>{baseLabel}</span>
                <span
                  data-testid={
                    isDiffLeft && isDiffRight
                      ? "diff-both-badge"
                      : isDiffLeft
                      ? "diff-left-badge"
                      : "diff-right-badge"
                  }
                  style={{
                    fontSize: "10px",
                    fontWeight: 700,
                    padding: "1px 6px",
                    borderRadius: "4px",
                    backgroundColor: "#1e293b",
                    color: "#ffffff",
                    letterSpacing: "0.04em",
                  }}
                >
                  {isDiffLeft && isDiffRight
                    ? "LEFT / RIGHT"
                    : isDiffLeft
                    ? "LEFT"
                    : "RIGHT"}
                </span>
              </div>
            ) : (
              baseLabel
            ),
        },
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        style: getNodeStyle(node, isSelected),
        className: isSelected ? "selected-node highlighted-node" : undefined,
      };
    });
  }, [timelineNodes, selectedTick, diffLeftNode, diffRightNode, primaryBranchId]);

  const edges: Edge[] = useMemo(() => {
    return timelineEdges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
    }));
  }, [timelineEdges]);

  const tickMap = useMemo(
    () => buildTickMap(timelineNodes, snapshotsByTick, primaryBranchId),
    [timelineNodes, snapshotsByTick, primaryBranchId]
  );

  const selectedTickDetails = getTickDetails(tickMap, selectedTick);
  const selectedNode = selectedTickDetails.node;
  const snapshot = selectedTickDetails.snapshot;
  const isTimelineLoaded = Boolean(timeline && timeline.branch_info);
  const exportFilename = isTimelineLoaded
    ? getExportFilename(timeline)
    : null;
  const showGuardrailBanner =
    selectedNode?.gate_passed === false && !resumedTicks[selectedTick];
  const bannerLlmOutput =
    (selectedNode as (TimelineNode & { llm_output?: string }) | undefined)
      ?.llm_output ??
    snapshot?.llm_output ??
    "";

  const onNodeClick = (_: React.MouseEvent, node: Node) => {
    const clickedNode =
      timelineNodes.find((n) => n.node_id === node.id) ??
      (node.data as unknown as TimelineNode);
    const tick = clickedNode?.lamport_tick;
    if (typeof tick === "number") {
      setSelectedTick(tick);
    }

    if (clickedNode?.state_hash) {
      if (!diffLeftNode || diffRightNode) {
        setDiffLeftNode(clickedNode);
        setDiffRightNode(null);
      } else {
        setDiffRightNode(clickedNode);
      }
    }
  };

  const handleBranchChange = async (nextBranchId: string) => {
    setIsTimelineLoading(true);
    setTimelineError(null);
    try {
      const data = await getTimeline(nextBranchId);
      setSelectedBranchId(nextBranchId);
      setTimeline(data);
      setTimelineSource(getTimelineSource(data) ?? "mock");
      setResumedTicks({});
      setDiffLeftNode(null);
      setDiffRightNode(null);

      const availableTicks = data.nodes.map((n) => n.lamport_tick);
      const fallbackTick = availableTicks.length > 0 ? Math.min(...availableTicks) : 0;
      setSelectedTick((prev) =>
        availableTicks.includes(prev) ? prev : fallbackTick
      );

      const branchList = await getBranches(data);
      const hasBranch = branchList.some((b) => b.branch_id === nextBranchId);
      setBranches(
        hasBranch
          ? branchList
          : [
              ...branchList,
              {
                branch_id: nextBranchId,
                name: data.branch_info?.name || nextBranchId,
                parent_branch_id: data.branch_info?.parent_branch_id ?? null,
                fork_lamport_tick: data.branch_info?.fork_lamport_tick ?? null,
              },
            ]
      );
    } catch (err) {
      setTimelineError(
        err instanceof Error
          ? err.message
          : `Failed to load branch "${nextBranchId}".`
      );
    } finally {
      setIsTimelineLoading(false);
    }
  };

  const applyImportedTimeline = async (imported: TimelineResponse) => {
    const importedBranchId = imported.branch_info?.branch_id || "main";
    setTimeline(imported);
    setSelectedBranchId(importedBranchId);
    setBranches(deriveFallbackBranches(imported));
    setResumedTicks({});
    setDiffLeftNode(null);
    setDiffRightNode(null);
    const primaryNodes = imported.nodes.filter(
      (n) => n.branch_id === importedBranchId
    );
    const candidateNodes =
      primaryNodes.length > 0 ? primaryNodes : imported.nodes;
    setSelectedTick(
      candidateNodes.length > 0
        ? Math.min(...candidateNodes.map((n) => n.lamport_tick))
        : 0
    );
    await saveTimeline("main", imported);
    if (importedBranchId !== "main") {
      await saveTimeline(importedBranchId, imported);
    }
    setTimelineSource("cache");
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportError(null);
    try {
      const imported = await importTimelineFile(file);
      await applyImportedTimeline(imported);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : "Invalid timeline fixture file."
      );
    } finally {
      e.target.value = "";
    }
  };

  const handleLoadDemo = async () => {
    setImportError(null);
    try {
      const res = await fetchWithTimeout("/samples/demo.chronosync.json");
      if (!res.ok) {
        throw new Error(`Failed to fetch demo fixture (${res.status}).`);
      }
      const text = await res.text();
      const file = new File([text], "demo.chronosync.json", {
        type: "application/json",
      });
      const imported = await importTimelineFile(file);
      await applyImportedTimeline(imported);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : "Failed to load demo fixture."
      );
    }
  };

  return (
    <div className="timeline-layout">
      <div className="timeline-main-pane">
        <div
          data-testid="timeline-toolbar"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "8px",
            padding: "8px 16px",
            backgroundColor: "#f8fafc",
            borderBottom: "1px solid #e2e8f0",
          }}
        >
          <select
            data-testid="branch-selector"
            aria-label="Select branch"
            value={selectedBranchId}
            onChange={(e) => handleBranchChange(e.target.value)}
            style={{
              padding: "6px 10px",
              backgroundColor: "#ffffff",
              color: "#1f2937",
              border: "1px solid #cbd5e1",
              borderRadius: "6px",
              fontSize: "13px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {branches.map((branch) => (
              <option key={branch.branch_id} value={branch.branch_id}>
                {branch.name || branch.branch_id}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="export-button"
            aria-label="Export"
            disabled={!isTimelineLoaded}
            title={
              exportFilename
                ? `Download ${exportFilename}`
                : "No timeline loaded"
            }
            onClick={() => {
              if (isTimelineLoaded) {
                exportTimeline(timeline);
              }
            }}
            style={{
              padding: "6px 12px",
              backgroundColor: "#ffffff",
              color: "#1f2937",
              border: "1px solid #cbd5e1",
              borderRadius: "6px",
              fontSize: "13px",
              fontWeight: 600,
              cursor: isTimelineLoaded ? "pointer" : "not-allowed",
              opacity: isTimelineLoaded ? 1 : 0.5,
            }}
          >
            Export
          </button>
          {exportFilename && (
            <span
              data-testid="export-filename"
              style={{
                fontSize: "12px",
                color: "#475569",
                fontFamily: "monospace",
              }}
            >
              {exportFilename}
            </span>
          )}
          <button
            type="button"
            data-testid="import-button"
            aria-label="Import"
            onClick={() => fileInputRef.current?.click()}
            style={{
              padding: "6px 12px",
              backgroundColor: "#ffffff",
              color: "#1f2937",
              border: "1px solid #cbd5e1",
              borderRadius: "6px",
              fontSize: "13px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Import
          </button>
          <button
            type="button"
            data-testid="load-demo-button"
            aria-label="Load demo"
            onClick={handleLoadDemo}
            style={{
              padding: "6px 12px",
              backgroundColor: "#ffffff",
              color: "#1f2937",
              border: "1px solid #cbd5e1",
              borderRadius: "6px",
              fontSize: "13px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Load demo
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.chronosync.json,application/json"
            aria-label="Import timeline fixture file"
            data-testid="import-file-input"
            onChange={handleImportFile}
            style={{ display: "none" }}
          />
          <span
            data-testid="timeline-source-badge"
            style={{
              padding: "3px 8px",
              borderRadius: "9999px",
              fontSize: "12px",
              fontWeight: 600,
              backgroundColor:
                timelineSource === "live"
                  ? "#dcfce7"
                  : timelineSource === "cache"
                  ? "#dbeafe"
                  : "#f1f5f9",
              color:
                timelineSource === "live"
                  ? "#166534"
                  : timelineSource === "cache"
                  ? "#1e40af"
                  : "#475569",
              border:
                timelineSource === "live"
                  ? "1px solid #86efac"
                  : timelineSource === "cache"
                  ? "1px solid #93c5fd"
                  : "1px solid #cbd5e1",
            }}
          >
            {timelineSource === "live"
              ? "Live API"
              : timelineSource === "cache"
              ? "Cached"
              : "Mock data"}
          </span>
          {isLiveConnected && (
            <span
              data-testid="live-dot"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "5px",
                fontSize: "12px",
                fontWeight: 600,
                color: "#166534",
              }}
            >
              <span
                style={{
                  width: "8px",
                  height: "8px",
                  borderRadius: "9999px",
                  backgroundColor: "#22c55e",
                  display: "inline-block",
                }}
              />
              Live
            </span>
          )}
          <span
            data-testid="scrub-latency"
            style={{
              padding: "3px 8px",
              borderRadius: "4px",
              fontSize: "12px",
              fontWeight: 600,
              fontFamily: "monospace",
              backgroundColor:
                scrubMs === null || scrubMs < 16 ? "#dcfce7" : "#fef3c7",
              color:
                scrubMs === null || scrubMs < 16 ? "#166534" : "#92400e",
            }}
          >
            Scrub: {(scrubMs ?? 0).toFixed(1)} ms
          </span>
          {isTimelineLoading && (
            <span
              data-testid="timeline-loading"
              style={{
                fontSize: "12px",
                color: "#475569",
                fontWeight: 500,
              }}
            >
              Loading timeline...
            </span>
          )}
          {timelineError && (
            <div
              role="alert"
              aria-label="Timeline error"
              data-testid="timeline-error"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                padding: "4px 10px",
                backgroundColor: "#fef2f2",
                border: "1px solid #fca5a5",
                borderRadius: "6px",
                fontSize: "13px",
                color: "#dc2626",
                fontWeight: 500,
              }}
            >
              <span>{timelineError}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                data-testid="dismiss-timeline-error"
                onClick={() => setTimelineError(null)}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#991b1b",
                  fontWeight: 700,
                  cursor: "pointer",
                  fontSize: "14px",
                  lineHeight: 1,
                  padding: "0 2px",
                }}
              >
                ×
              </button>
            </div>
          )}
          {importError && (
            <span
              role="alert"
              data-testid="import-error"
              style={{
                fontSize: "13px",
                color: "#dc2626",
                fontWeight: 500,
              }}
            >
              {importError}
            </span>
          )}
          {(diffLeftNode || diffRightNode) && (
            <div
              data-testid="diff-selection-labels"
              style={{
                marginLeft: "auto",
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "12px",
                color: "#334155",
              }}
            >
              {diffLeftNode && (
                <span
                  data-testid="diff-left-label"
                  style={{
                    padding: "2px 8px",
                    backgroundColor: "#e2e8f0",
                    borderRadius: "4px",
                    fontWeight: 600,
                  }}
                >
                  Left: T{diffLeftNode.lamport_tick} ({diffLeftNode.state_hash})
                </span>
              )}
              {diffRightNode && (
                <span
                  data-testid="diff-right-label"
                  style={{
                    padding: "2px 8px",
                    backgroundColor: "#e2e8f0",
                    borderRadius: "4px",
                    fontWeight: 600,
                  }}
                >
                  Right: T{diffRightNode.lamport_tick} ({diffRightNode.state_hash})
                </span>
              )}
            </div>
          )}
        </div>
        {showGuardrailBanner && (
          <div
            role="alert"
            aria-label="Guardrail failure banner"
            data-testid="guardrail-banner"
            style={{
              backgroundColor: "#dc2626",
              color: "#ffffff",
              borderBottom: "2px solid #991b1b",
              padding: "12px 20px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "16px",
              fontSize: "14px",
            }}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "4px",
                minWidth: 0,
              }}
            >
              <strong style={{ fontWeight: 700 }}>
                Execution paused at T{selectedTick}: guardrail failed
              </strong>
              {bannerLlmOutput && (
                <span
                  style={{
                    fontSize: "13px",
                    color: "#fee2e2",
                    wordBreak: "break-word",
                  }}
                >
                  {bannerLlmOutput}
                </span>
              )}
            </div>
            <button
              type="button"
              aria-label="Resume"
              data-testid="resume-button"
              onClick={() =>
                setResumedTicks((prev) => ({
                  ...prev,
                  [selectedTick]: true,
                }))
              }
              style={{
                padding: "6px 14px",
                backgroundColor: "#ffffff",
                color: "#991b1b",
                border: "1px solid #fca5a5",
                borderRadius: "6px",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              Resume
            </button>
          </div>
        )}
        <div
          style={{
            flex: 1,
            width: "100%",
            minHeight: 0,
            position: "relative",
          }}
        >
          {!isTimelineLoaded ? (
            <div
              data-testid="empty-timeline-message"
              style={{
                height: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "24px",
                color: "#475569",
                fontSize: "14px",
                textAlign: "center",
              }}
            >
              No timeline loaded. Import a fixture or click Load demo to inspect
              a run.
            </div>
          ) : nodes.length === 0 ? (
            <div
              data-testid="empty-branch-message"
              style={{
                height: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "24px",
                color: "#475569",
                fontSize: "14px",
                textAlign: "center",
              }}
            >
              This branch has zero nodes. Commit steps or select another branch.
            </div>
          ) : (
            <ReactFlow
              nodes={nodes}
              edges={edges}
              onNodeClick={onNodeClick}
              fitView
            >
              <Background />
              <Controls />
            </ReactFlow>
          )}
        </div>

        <div
          style={{
            padding: "16px 24px",
            borderTop: "1px solid #e2e8f0",
            backgroundColor: "#ffffff",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "16px",
          }}
        >
          <input
            type="range"
            min={minTick}
            max={maxTick}
            step={1}
            value={selectedTick}
            onChange={(e) => {
              scrubStartRef.current =
                typeof performance !== "undefined" ? performance.now() : null;
              setSelectedTick(Number(e.target.value));
            }}
            aria-label="Timeline scrubber"
            style={{ flex: 1, cursor: "pointer" }}
          />
          <span
            style={{
              fontWeight: 600,
              fontSize: "14px",
              color: "#1f2937",
              minWidth: "48px",
            }}
          >
            Tick: <span>{selectedTick}</span>
          </span>
          <span
            style={{
              fontSize: "12px",
              color: "#64748b",
            }}
          >
            Use arrow keys to scrub
          </span>
        </div>
      </div>

      <aside
        data-testid="side-panel"
        className="timeline-side-panel"
      >
        <div
          role="tablist"
          aria-label="Inspector panels"
          style={{
            display: "flex",
            gap: "6px",
            borderBottom: "1px solid #e2e8f0",
            paddingBottom: "10px",
          }}
        >
          {(
            [
              { id: "details", label: "Details" },
              { id: "fork", label: "Fork" },
              { id: "diff", label: "Diff" },
            ] as const
          ).map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={tab.label}
                data-testid={`tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                style={{
                  flex: 1,
                  padding: "6px 10px",
                  borderRadius: "6px",
                  border: isActive
                    ? "1px solid #2563eb"
                    : "1px solid #cbd5e1",
                  backgroundColor: isActive ? "#2563eb" : "#ffffff",
                  color: isActive ? "#ffffff" : "#334155",
                  fontSize: "13px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          aria-label="Details"
          style={{
            display: activeTab === "details" ? "flex" : "none",
            flexDirection: "column",
            gap: 16,
          }}
        >
          <ErrorBoundary panelName="Details">
            <h2
              style={{
                fontSize: "16px",
                fontWeight: 700,
                margin: 0,
                color: "#0f172a",
              }}
            >
              Tick Details
            </h2>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 12,
                fontSize: "14px",
                color: "#1f2937",
              }}
            >
              <div>
                <strong style={{ color: "#475569" }}>lamport_tick:</strong>{" "}
                <span data-testid="lamport_tick">
                  {selectedNode?.lamport_tick ?? selectedTick}
                </span>
              </div>

              <div>
                <strong style={{ color: "#475569" }}>agent_id:</strong>{" "}
                <span data-testid="agent_id">{selectedNode?.agent_id ?? ""}</span>
              </div>

              <div>
                <strong style={{ color: "#475569" }}>state_hash:</strong>{" "}
                <span
                  data-testid="state_hash"
                  style={{ fontFamily: "monospace" }}
                >
                  {selectedNode?.state_hash ?? snapshot?.state_hash ?? ""}
                </span>
              </div>

              <div>
                <strong style={{ color: "#475569" }}>token_cost:</strong>{" "}
                <span data-testid="token_cost">
                  {selectedNode?.token_cost !== undefined
                    ? selectedNode.token_cost
                    : ""}
                </span>
              </div>

              <div>
                <strong style={{ color: "#475569" }}>gate_passed:</strong>{" "}
                <span data-testid="gate_passed">
                  {selectedNode !== undefined
                    ? String(selectedNode.gate_passed)
                    : ""}
                </span>
              </div>

              <div>
                <strong style={{ color: "#475569" }}>llm_output:</strong>
                <div
                  data-testid="llm_output"
                  style={{
                    marginTop: 6,
                    padding: "10px",
                    backgroundColor: "#ffffff",
                    border: "1px solid #cbd5e1",
                    borderRadius: "6px",
                    whiteSpace: "pre-wrap",
                    fontSize: "13px",
                    lineHeight: "1.4",
                    color: snapshot ? "#0f172a" : "#64748b",
                    fontStyle: snapshot ? "normal" : "italic",
                  }}
                >
                  {snapshot
                    ? snapshot.llm_output
                    : `No snapshot available for tick T${selectedTick}.`}
                </div>
              </div>
              {!selectedNode && (
                <div
                  data-testid="missing-node-message"
                  style={{
                    fontSize: "12px",
                    color: "#64748b",
                    fontStyle: "italic",
                  }}
                >
                  No node recorded at tick T{selectedTick}.
                </div>
              )}
            </div>
          </ErrorBoundary>
        </div>

        <div
          role="tabpanel"
          aria-label="Fork"
          style={{ display: activeTab === "fork" ? "block" : "none" }}
        >
          <ErrorBoundary panelName="Fork">
            <ForkPanel
              node={selectedNode}
              snapshot={snapshot}
              snapshots_by_tick={snapshotsByTick}
              selectedTick={selectedTick}
              locked_prng_seed={timeline.branch_info?.locked_prng_seed}
              onForked={handleBranchChange}
            />
          </ErrorBoundary>
        </div>

        <div
          role="tabpanel"
          aria-label="Diff"
          style={{ display: activeTab === "diff" ? "block" : "none" }}
        >
          <ErrorBoundary panelName="Diff">
            <DiffInspector
              timeline={timeline}
              nodes={timelineNodes}
              snapshots_by_tick={snapshotsByTick}
              selectedTick={selectedTick}
              leftStateHash={diffLeftNode?.state_hash}
              rightStateHash={diffRightNode?.state_hash}
            />
          </ErrorBoundary>
        </div>
      </aside>
    </div>
  );
}
