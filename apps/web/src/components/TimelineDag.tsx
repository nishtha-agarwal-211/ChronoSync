"use client";

import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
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
import {
  getBranches,
  deriveFallbackBranches,
  type BranchListItem,
} from "@/lib/getBranches";
import {
  exportTimeline,
  getExportFilename,
  importTimelineFile,
} from "@/lib/fixture";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";
import { subscribeToTimeline } from "@/lib/liveUpdates";
import { buildTickMap, getTickDetails } from "@/lib/tickLookup";
import mockTimeline from "@/mocks/timeline.json";
import ForkPanel, { type ForkCreatedMeta } from "@/components/ForkPanel";
import DiffInspector from "@/components/DiffInspector";
import ErrorBoundary from "@/components/ErrorBoundary";
import ChronoNode, { type ChronoFlowNode } from "@/components/ChronoNode";
import ThemeToggle from "@/components/ThemeToggle";
import GuideModal from "@/components/GuideModal";
import { useColorScheme } from "@/components/useColorScheme";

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

const nodeTypes = {
  chrono: ChronoNode,
};

function findSnapshotForNode(
  node: TimelineNode | undefined,
  snapshotsByTick: Record<string | number, TimelineSnapshot>,
  primaryBranchId: string
): TimelineSnapshot | undefined {
  if (!node || !snapshotsByTick) return undefined;

  const branchKey = `${node.branch_id}-${node.lamport_tick}`;
  if (snapshotsByTick[branchKey]) {
    return snapshotsByTick[branchKey];
  }

  for (const snap of Object.values(snapshotsByTick)) {
    if (snap && snap.state_hash === node.state_hash) {
      return snap;
    }
  }

  if (node.branch_id === primaryBranchId) {
    return (
      snapshotsByTick[String(node.lamport_tick)] ??
      snapshotsByTick[node.lamport_tick]
    );
  }

  return undefined;
}

function getStepSummary(
  node: TimelineNode,
  snapshot: TimelineSnapshot | undefined
): string {
  if (!snapshot) {
    return node.gate_passed ? `Step T${node.lamport_tick}` : "Guardrail blocked";
  }

  const rawOut = snapshot.llm_output?.trim() ?? "";
  if (rawOut.length > 0 && !rawOut.startsWith("{")) {
    return rawOut;
  }

  if (snapshot.prompt_input?.trim()) {
    return snapshot.prompt_input.trim();
  }

  if (rawOut.startsWith("{")) {
    try {
      const parsed = JSON.parse(rawOut) as Record<string, unknown>;
      if (typeof parsed.action === "string") {
        return parsed.action.replace(/_/g, " ");
      }
      if (typeof parsed.strategy === "string") {
        return parsed.strategy.replace(/_/g, " ");
      }
    } catch {
      // Ignore invalid JSON
    }
  }

  return `Step T${node.lamport_tick}`;
}

export default function TimelineDag(props: TimelineDagProps) {
  const [selectedTick, setSelectedTick] = useState<number>(0);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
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
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [copiedHash, setCopiedHash] = useState<boolean>(false);
  const [isGuideOpen, setIsGuideOpen] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrubStartRef = useRef<number | null>(null);
  const { resolvedTheme } = useColorScheme();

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
          setSelectedTick((prev) =>
            ticks.includes(prev) ? prev : minLoadedTick
          );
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

  const primaryBranchId =
    timeline?.branch_info?.branch_id || selectedBranchId || "main";

  const { minTick, maxTick, primaryTicks } = useMemo(() => {
    const primaryNodes = timelineNodes.filter(
      (node) => node.branch_id === primaryBranchId
    );
    const candidateNodes =
      primaryNodes.length > 0 ? primaryNodes : timelineNodes;
    if (candidateNodes.length === 0) {
      return { minTick: 0, maxTick: 0, primaryTicks: [] as number[] };
    }
    const ticks = Array.from(
      new Set(candidateNodes.map((n) => n.lamport_tick))
    ).sort((a, b) => a - b);
    return {
      minTick: ticks[0] ?? 0,
      maxTick: ticks[ticks.length - 1] ?? 0,
      primaryTicks: ticks,
    };
  }, [timelineNodes, primaryBranchId]);

  const selectTickWithMeasure = useCallback((nextTick: number) => {
    scrubStartRef.current =
      typeof performance !== "undefined" ? performance.now() : null;
    setSelectedTick(nextTick);
    setSelectedNodeId(null);
  }, []);

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      setSelectedTick((prev) => {
        if (prev >= maxTick) {
          setIsPlaying(false);
          return prev;
        }
        scrubStartRef.current =
          typeof performance !== "undefined" ? performance.now() : null;
        return prev + 1;
      });
    }, 750);

    return () => window.clearInterval(timer);
  }, [isPlaying, maxTick]);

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
        setIsPlaying(false);
        selectTickWithMeasure(Math.max(minTick, selectedTick - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setIsPlaying(false);
        selectTickWithMeasure(Math.min(maxTick, selectedTick + 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        setIsPlaying(false);
        selectTickWithMeasure(minTick);
      } else if (e.key === "End") {
        e.preventDefault();
        setIsPlaying(false);
        selectTickWithMeasure(maxTick);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [minTick, maxTick, selectedTick, selectTickWithMeasure]);

  const branchLaneMap = useMemo(() => {
    const lanes = new Map<string, number>();
    lanes.set(primaryBranchId, 0);
    let nextLane = 1;
    for (const node of timelineNodes) {
      if (!lanes.has(node.branch_id)) {
        lanes.set(node.branch_id, nextLane++);
      }
    }
    return lanes;
  }, [timelineNodes, primaryBranchId]);

  const nodes: ChronoFlowNode[] = useMemo(() => {
    const TICK_SPACING = 220;
    const LANE_SPACING = 152;
    const START_X = 60;
    const START_Y = 82;

    return timelineNodes.map((node, index) => {
      const isPrimary = node.branch_id === primaryBranchId;
      const isSelected = selectedNodeId
        ? node.node_id === selectedNodeId
        : isPrimary && node.lamport_tick === selectedTick;
      const isDiffLeft = diffLeftNode?.node_id === node.node_id;
      const isDiffRight = diffRightNode?.node_id === node.node_id;
      const laneIndex = branchLaneMap.get(node.branch_id) ?? (isPrimary ? 0 : 1);
      const x = START_X + node.lamport_tick * TICK_SPACING;
      const y = START_Y + laneIndex * LANE_SPACING;
      const nodeSnap = findSnapshotForNode(node, snapshotsByTick, primaryBranchId);
      const stepSummary = getStepSummary(node, nodeSnap);

      return {
        id: node.node_id,
        type: "chrono",
        position: { x, y },
        data: {
          ...node,
          isSelected,
          isPrimaryBranch: isPrimary,
          isDiffLeft,
          isDiffRight,
          stepSummary,
          animDelayMs: index * 20,
        },
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        className: isSelected ? "selected-node highlighted-node" : undefined,
      };
    });
  }, [
    timelineNodes,
    selectedTick,
    selectedNodeId,
    diffLeftNode,
    diffRightNode,
    primaryBranchId,
    branchLaneMap,
    snapshotsByTick,
  ]);

  const nodeById = useMemo(() => {
    const map = new Map<string, TimelineNode>();
    for (const n of timelineNodes) {
      map.set(n.node_id, n);
    }
    return map;
  }, [timelineNodes]);

  const edges: Edge[] = useMemo(() => {
    const accentColor = resolvedTheme === "dark" ? "#14b8a6" : "#0f766e";
    const forkColor = resolvedTheme === "dark" ? "#f59e0b" : "#b45309";
    const dangerColor = resolvedTheme === "dark" ? "#f87171" : "#b91c1c";
    const mutedColor = resolvedTheme === "dark" ? "#52525b" : "#a8a29e";

    return timelineEdges.map((edge) => {
      const sourceNode = nodeById.get(edge.source);
      const targetNode = nodeById.get(edge.target);
      const isForkEdge =
        Boolean(targetNode && targetNode.branch_id !== primaryBranchId) ||
        Boolean(
          sourceNode &&
            targetNode &&
            sourceNode.branch_id !== targetNode.branch_id
        );
      const isDangerEdge = targetNode?.gate_passed === false;
      const isActivePath =
        !isForkEdge &&
        !isDangerEdge &&
        targetNode !== undefined &&
        targetNode.lamport_tick <= selectedTick;

      const edgeClass = isDangerEdge
        ? "cs-edge-danger"
        : isForkEdge
        ? "cs-edge-fork"
        : isActivePath
        ? "cs-edge-active"
        : "";

      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: isForkEdge ? "smoothstep" : "default",
        className: edgeClass || undefined,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 15,
          height: 15,
          color: isDangerEdge
            ? dangerColor
            : isForkEdge
            ? forkColor
            : isActivePath
            ? accentColor
            : mutedColor,
        },
      };
    });
  }, [timelineEdges, nodeById, primaryBranchId, selectedTick, resolvedTheme]);

  const tickMap = useMemo(
    () => buildTickMap(timelineNodes, snapshotsByTick, primaryBranchId),
    [timelineNodes, snapshotsByTick, primaryBranchId]
  );

  const selectedTickDetails = getTickDetails(tickMap, selectedTick);
  const explicitNode = selectedNodeId ? nodeById.get(selectedNodeId) : undefined;
  const selectedNode = explicitNode ?? selectedTickDetails.node;
  const snapshot = explicitNode
    ? findSnapshotForNode(explicitNode, snapshotsByTick, primaryBranchId)
    : selectedTickDetails.snapshot;
  const activeStepSummary = selectedNode
    ? getStepSummary(selectedNode, snapshot)
    : `Tick T${selectedTick}`;

  const firstFailedNode = useMemo(
    () =>
      timelineNodes.find(
        (n) => n.branch_id === primaryBranchId && n.gate_passed === false
      ) ?? timelineNodes.find((n) => n.gate_passed === false),
    [timelineNodes, primaryBranchId]
  );

  const forkComparisonPair = useMemo(() => {
    const forkNodes = timelineNodes.filter((n) => n.branch_id !== primaryBranchId);
    if (forkNodes.length === 0) return null;
    const targetFork =
      forkNodes.find((n) => n.lamport_tick === (firstFailedNode?.lamport_tick ?? -1)) ??
      forkNodes[0];
    const matchingPrimary =
      timelineNodes.find(
        (n) =>
          n.branch_id === primaryBranchId &&
          n.lamport_tick === targetFork.lamport_tick
      ) ?? timelineNodes.find((n) => n.branch_id === primaryBranchId);
    if (!matchingPrimary) return null;
    return { left: matchingPrimary, right: targetFork };
  }, [timelineNodes, primaryBranchId, firstFailedNode]);
  const isTimelineLoaded = Boolean(timeline && timeline.branch_info);
  const exportFilename = isTimelineLoaded ? getExportFilename(timeline) : null;
  const showGuardrailBanner =
    selectedNode?.gate_passed === false && !resumedTicks[selectedTick];
  const bannerLlmOutput =
    (selectedNode as (TimelineNode & { llm_output?: string }) | undefined)
      ?.llm_output ??
    snapshot?.llm_output ??
    "";

  const branchSummary = useMemo(() => {
    const branchNodes = timelineNodes.filter(
      (n) => n.branch_id === primaryBranchId
    );
    const totalTokens = branchNodes.reduce(
      (sum, n) => sum + (n.is_cached_cow ? 0 : n.token_cost ?? 0),
      0
    );
    const cachedCount = branchNodes.filter((n) => n.is_cached_cow).length;
    return {
      stepCount: branchNodes.length,
      totalTokens,
      cachedCount,
    };
  }, [timelineNodes, primaryBranchId]);

  const onNodeClick = (_: React.MouseEvent, node: Node) => {
    setIsPlaying(false);
    const clickedNode =
      timelineNodes.find((n) => n.node_id === node.id) ??
      (node.data as unknown as TimelineNode);
    const tick = clickedNode?.lamport_tick;
    if (typeof tick === "number") {
      scrubStartRef.current =
        typeof performance !== "undefined" ? performance.now() : null;
      setSelectedTick(tick);
      setSelectedNodeId(clickedNode.node_id ?? null);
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
    setIsPlaying(false);
    setIsTimelineLoading(true);
    setTimelineError(null);
    setImportError(null);
    try {
      const data = await getTimeline(nextBranchId);
      setSelectedBranchId(nextBranchId);
      setTimeline(data);
      setTimelineSource(getTimelineSource(data) ?? "mock");
      setResumedTicks({});
      setSelectedNodeId(null);
      setDiffLeftNode(null);
      setDiffRightNode(null);

      const availableTicks = data.nodes.map((n) => n.lamport_tick);
      const fallbackTick =
        availableTicks.length > 0 ? Math.min(...availableTicks) : 0;
      setSelectedTick((prev) =>
        availableTicks.includes(prev) ? prev : fallbackTick
      );

      const branchList = await getBranches(data);
      setBranches((prev) => {
        const merged = new Map<string, BranchListItem>();
        for (const b of prev) merged.set(b.branch_id, b);
        for (const b of branchList) merged.set(b.branch_id, b);
        if (!merged.has(nextBranchId)) {
          merged.set(nextBranchId, {
            branch_id: nextBranchId,
            name: data.branch_info?.name || nextBranchId,
            parent_branch_id: data.branch_info?.parent_branch_id ?? null,
            fork_lamport_tick: data.branch_info?.fork_lamport_tick ?? null,
          });
        }
        return Array.from(merged.values());
      });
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

  const handleForked = async (newBranchId: string, meta?: ForkCreatedMeta) => {
    setTimelineError(null);
    setImportError(null);

    if (!meta || meta.response.source === "api") {
      await handleBranchChange(newBranchId);
      return;
    }

    // Offline / mock mode: construct a local CoW-forked branch in IndexedDB and state
    const parentId = meta.parentBranchId || primaryBranchId;
    const forkTick = meta.forkTick;
    const parentNodes = timelineNodes
      .filter((n) => n.branch_id === parentId && n.lamport_tick < forkTick)
      .sort((a, b) => a.lamport_tick - b.lamport_tick);

    const prefixNodes: TimelineNode[] = parentNodes.map((n) => ({
      ...n,
      node_id: `${newBranchId}-cow-${n.lamport_tick}`,
      branch_id: newBranchId,
      is_cached_cow: true,
    }));

    const parentTickNode = timelineNodes.find(
      (n) => n.branch_id === parentId && n.lamport_tick === forkTick
    );
    const parentTickSnap = findSnapshotForNode(
      parentTickNode,
      snapshotsByTick,
      parentId
    );
    const baseBlob =
      meta.editedState ??
      (typeof parentTickSnap?.memory_blob_json === "object" &&
      parentTickSnap.memory_blob_json !== null
        ? {
            ...(parentTickSnap.memory_blob_json as Record<string, unknown>),
            branch: newBranchId,
            gate_passed: true,
          }
        : { step: forkTick, branch: newBranchId, gate_passed: true });

    const newHash = `fork-${forkTick}-${Math.abs(
      Array.from(`${newBranchId}:${meta.editedPrompt ?? ""}`).reduce(
        (acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0,
        7
      )
    )
      .toString(16)
      .slice(0, 6)}`;

    const forkedNode: TimelineNode = {
      node_id: `node-${newBranchId}-${forkTick}`,
      branch_id: newBranchId,
      lamport_tick: forkTick,
      agent_id: meta.agentId || parentTickNode?.agent_id || "agent-1",
      state_hash: newHash,
      token_cost: parentTickNode?.token_cost ?? 180,
      is_cached_cow: false,
      gate_passed: true,
    };

    const nextSnapshots: TimelineResponse["snapshots_by_tick"] = {
      ...snapshotsByTick,
    };
    for (const pNode of parentNodes) {
      const snap = findSnapshotForNode(pNode, snapshotsByTick, parentId);
      if (snap) {
        nextSnapshots[String(pNode.lamport_tick)] = snap;
      }
    }
    const forkedSnap = {
      state_hash: newHash,
      prompt_input:
        meta.editedPrompt ??
        parentTickSnap?.prompt_input ??
        `Forked at T${forkTick}`,
      llm_output: meta.editedPrompt
        ? `Forked branch "${newBranchId}" with updated prompt`
        : `Forked branch "${newBranchId}" with edited state JSON`,
      memory_blob_json: baseBlob,
    };
    nextSnapshots[String(forkTick)] = forkedSnap;
    nextSnapshots[`${newBranchId}-${forkTick}`] = forkedSnap;

    const branchNodes = [...prefixNodes, forkedNode];
    const branchEdges = branchNodes.slice(1).map((n, idx) => ({
      id: `edge-${newBranchId}-${branchNodes[idx].lamport_tick}-${n.lamport_tick}`,
      source: branchNodes[idx].node_id,
      target: n.node_id,
    }));

    const localForkTimeline: TimelineResponse = {
      branch_info: {
        branch_id: newBranchId,
        name: newBranchId,
        parent_branch_id: parentId,
        fork_lamport_tick: forkTick,
        locked_prng_seed: timeline.branch_info?.locked_prng_seed ?? 1337,
      },
      nodes: branchNodes,
      edges: branchEdges,
      snapshots_by_tick: nextSnapshots,
    };

    try {
      await saveTimeline(newBranchId, localForkTimeline);
    } catch {
      // IndexedDB unavailable; keep in-memory state
    }

    setBranches((prev) =>
      prev.some((b) => b.branch_id === newBranchId)
        ? prev
        : [
            ...prev,
            {
              branch_id: newBranchId,
              name: newBranchId,
              parent_branch_id: parentId,
              fork_lamport_tick: forkTick,
            },
          ]
    );
    setSelectedBranchId(newBranchId);
    setTimeline(localForkTimeline);
    setTimelineSource("cache");
    setResumedTicks({});
    setDiffLeftNode(null);
    setDiffRightNode(null);
    setSelectedTick(forkTick);
    setSelectedNodeId(forkedNode.node_id);
  };

  const applyImportedTimeline = async (imported: TimelineResponse) => {
    setIsPlaying(false);
    setTimelineError(null);
    setImportError(null);
    const importedBranchId = imported.branch_info?.branch_id || "main";
    setTimeline(imported);
    setSelectedBranchId(importedBranchId);
    setBranches(deriveFallbackBranches(imported));
    setResumedTicks({});
    setSelectedNodeId(null);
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
    setTimelineError(null);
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

  const handleCopyHash = async () => {
    const hashValue = selectedNode?.state_hash ?? snapshot?.state_hash;
    if (
      !hashValue ||
      typeof navigator === "undefined" ||
      !navigator.clipboard
    ) {
      return;
    }
    try {
      await navigator.clipboard.writeText(hashValue);
      setCopiedHash(true);
      window.setTimeout(() => setCopiedHash(false), 1400);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleCompareWithPrevious = () => {
    if (!selectedNode) return;
    const prevNode =
      timelineNodes.find(
        (n) =>
          n.branch_id === primaryBranchId &&
          n.lamport_tick === selectedNode.lamport_tick - 1
      ) ?? selectedNode;
    setDiffLeftNode(prevNode);
    setDiffRightNode(selectedNode);
    setActiveTab("diff");
  };

  const activeTabIndex =
    activeTab === "details" ? 0 : activeTab === "fork" ? 1 : 2;

  const sourceBadgeClass =
    timelineSource === "live"
      ? "cs-badge cs-badge-live"
      : timelineSource === "cache"
      ? "cs-badge cs-badge-cache"
      : "cs-badge";

  const sourceTooltip =
    timelineSource === "live"
      ? "Connected to ChronoSync API (:8000)"
      : timelineSource === "cache"
      ? "Loaded from browser IndexedDB cache / imported fixture"
      : "Bundled offline fixture";

  return (
    <div className="timeline-layout">
      <div className="timeline-main-pane">
        {/* Top Studio Toolbar */}
        <header data-testid="timeline-toolbar" className="cs-toolbar">
          <div className="cs-toolbar-group">
            <div className="cs-brand">
              <div className="cs-brand-mark" aria-hidden="true">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="9" />
                  <polyline points="12 7 12 12 15.5 14" />
                </svg>
              </div>
              <span className="cs-brand-title">ChronoSync</span>
            </div>

            <select
              data-testid="branch-selector"
              aria-label="Select branch"
              className="cs-select"
              value={selectedBranchId}
              onChange={(e) => handleBranchChange(e.target.value)}
            >
              {branches.map((branch) => (
                <option key={branch.branch_id} value={branch.branch_id}>
                  {branch.name || branch.branch_id}
                </option>
              ))}
            </select>

            {timeline.branch_info?.parent_branch_id && (
              <span className="cs-badge cs-badge-fork">
                ← {timeline.branch_info.parent_branch_id} @ T
                {timeline.branch_info.fork_lamport_tick ?? 0}
              </span>
            )}

            <span
              data-testid="timeline-source-badge"
              className={sourceBadgeClass}
              title={sourceTooltip}
            >
              {timelineSource === "live"
                ? "Live API"
                : timelineSource === "cache"
                ? "Cached"
                : "Mock data"}
            </span>

            {isLiveConnected && (
              <span data-testid="live-dot" className="cs-live-indicator">
                <span className="cs-live-dot-circle" aria-hidden="true" />
                Live
              </span>
            )}
          </div>

          <div className="cs-toolbar-group">
            <div className="cs-segmented-toolbar">
              <button
                type="button"
                data-testid="load-demo-button"
                aria-label="Load demo"
                className="cs-btn"
                onClick={handleLoadDemo}
                title="Load 12-step demo run"
              >
                Load demo
              </button>

              <button
                type="button"
                data-testid="import-button"
                aria-label="Import"
                className="cs-btn"
                onClick={() => fileInputRef.current?.click()}
                title="Import .chronosync.json"
              >
                Import
              </button>

              <button
                type="button"
                data-testid="export-button"
                aria-label="Export"
                className="cs-btn"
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
              >
                Export
              </button>
            </div>

            {exportFilename && (
              <span
                data-testid="export-filename"
                className="cs-mono"
                style={{
                  fontSize: "11px",
                  color: "var(--text-muted)",
                  maxWidth: "145px",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={exportFilename}
              >
                {exportFilename}
              </span>
            )}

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
              data-testid="scrub-latency"
              className={`cs-badge cs-mono ${
                scrubMs === null || scrubMs < 16
                  ? "cs-badge-live"
                  : "cs-badge-warn"
              }`}
              title="Scrub lookup latency (target < 16 ms)"
            >
              Scrub: {(scrubMs ?? 0).toFixed(1)} ms
            </span>

            {isTimelineLoading && (
              <span
                data-testid="timeline-loading"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: "12px",
                  color: "var(--text-secondary)",
                }}
              >
                <span className="cs-spinner" aria-hidden="true" />
                Loading timeline...
              </span>
            )}

            <button
              type="button"
              className="cs-btn cs-btn-icon"
              onClick={() => setIsGuideOpen(true)}
              aria-label="Shortcuts and concepts"
              title="Shortcuts & concepts"
            >
              ?
            </button>

            <ThemeToggle />
          </div>

          {(timelineError || importError || diffLeftNode || diffRightNode) && (
            <div
              style={{
                width: "100%",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "8px",
                paddingTop: "6px",
                borderTop: "1px solid var(--border-subtle)",
              }}
            >
              {timelineError && (
                <div
                  role="alert"
                  aria-label="Timeline error"
                  data-testid="timeline-error"
                  className="cs-badge cs-badge-danger"
                  style={{ gap: "8px", padding: "3px 9px" }}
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
                      color: "inherit",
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
                <div
                  role="alert"
                  data-testid="import-error"
                  className="cs-badge cs-badge-danger"
                  style={{ gap: "8px", padding: "3px 9px" }}
                >
                  <span>{importError}</span>
                  <button
                    type="button"
                    aria-label="Dismiss import error"
                    onClick={() => setImportError(null)}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "inherit",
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

              {(diffLeftNode || diffRightNode) && (
                <div
                  data-testid="diff-selection-labels"
                  style={{
                    marginLeft: "auto",
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: "6px",
                    fontSize: "12px",
                  }}
                >
                  <span style={{ color: "var(--text-muted)", fontWeight: 600 }}>
                    Compare:
                  </span>
                  {diffLeftNode && (
                    <span
                      data-testid="diff-left-label"
                      className="cs-badge cs-badge-cache cs-mono"
                    >
                      Left: T{diffLeftNode.lamport_tick} (
                      {diffLeftNode.state_hash.slice(0, 8)})
                    </span>
                  )}
                  {diffRightNode && (
                    <span
                      data-testid="diff-right-label"
                      className="cs-badge cs-badge-fork cs-mono"
                    >
                      Right: T{diffRightNode.lamport_tick} (
                      {diffRightNode.state_hash.slice(0, 8)})
                    </span>
                  )}
                  {diffLeftNode && diffRightNode && (
                    <button
                      type="button"
                      className="cs-btn cs-btn-primary"
                      style={{
                        minHeight: "24px",
                        padding: "2px 9px",
                        fontSize: "11.5px",
                      }}
                      onClick={() => setActiveTab("diff")}
                    >
                      Inspect Diff
                    </button>
                  )}
                  <button
                    type="button"
                    className="cs-btn"
                    style={{
                      minHeight: "24px",
                      padding: "2px 8px",
                      fontSize: "11.5px",
                    }}
                    onClick={() => {
                      setDiffLeftNode(null);
                      setDiffRightNode(null);
                    }}
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>
          )}
        </header>

        {/* Live Step Narrative Bar */}
        {isTimelineLoaded && (
          <div className="cs-story-bar">
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <span className="cs-badge cs-mono">
                T{selectedNode?.lamport_tick ?? selectedTick} ·{" "}
                {selectedNode?.branch_id ?? primaryBranchId}
              </span>
              <span
                style={{
                  fontWeight: 500,
                  color: "var(--text-primary)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={activeStepSummary}
              >
                {activeStepSummary}
              </span>
            </div>

            {forkComparisonPair && (
              <button
                type="button"
                className="cs-btn"
                style={{ minHeight: "26px", padding: "2px 9px", fontSize: "11.5px" }}
                onClick={() => {
                  setDiffLeftNode(forkComparisonPair.left);
                  setDiffRightNode(forkComparisonPair.right);
                  setActiveTab("diff");
                }}
              >
                Compare {forkComparisonPair.left.branch_id} vs{" "}
                {forkComparisonPair.right.branch_id} @ T
                {forkComparisonPair.right.lamport_tick}
              </button>
            )}
          </div>
        )}

        {/* Guardrail Failure Banner */}
        {showGuardrailBanner && (
          <div
            role="alert"
            aria-label="Guardrail failure banner"
            data-testid="guardrail-banner"
            className="cs-guardrail-banner"
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "3px",
                minWidth: 0,
              }}
            >
              <strong style={{ fontWeight: 700 }}>
                Execution paused at T{selectedTick}: guardrail failed
              </strong>
              {bannerLlmOutput && (
                <span
                  style={{
                    fontSize: "12.5px",
                    color: "rgba(255, 255, 255, 0.92)",
                    wordBreak: "break-word",
                  }}
                >
                  {bannerLlmOutput}
                </span>
              )}
            </div>
            <div className="cs-guardrail-actions">
              <button
                type="button"
                className="cs-btn"
                style={{
                  background: "rgba(255,255,255,0.16)",
                  color: "#ffffff",
                  borderColor: "rgba(255,255,255,0.35)",
                }}
                onClick={() => setActiveTab("fork")}
              >
                Fork &amp; Fix
              </button>
              <button
                type="button"
                aria-label="Resume"
                data-testid="resume-button"
                className="cs-btn"
                style={{
                  background: "#ffffff",
                  color: "#991b1b",
                  borderColor: "#ffffff",
                }}
                onClick={() =>
                  setResumedTicks((prev) => ({
                    ...prev,
                    [selectedTick]: true,
                  }))
                }
              >
                Resume
              </button>
            </div>
          </div>
        )}

        {/* Interactive DAG Viewport */}
        <div className="cs-dag-viewport">
          {isTimelineLoaded && nodes.length > 0 && (
            <div className="cs-dag-legend" aria-label="Graph legend">
              <span className="cs-legend-item">
                <span
                  className="cs-legend-swatch"
                  style={{
                    background: "var(--cow-bg)",
                    border: "1px dashed var(--cow-border)",
                  }}
                />
                CoW Cached
              </span>
              <span className="cs-legend-item">
                <span
                  className="cs-legend-swatch"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1.5px solid var(--success)",
                  }}
                />
                Executed
              </span>
              <span className="cs-legend-item">
                <span
                  className="cs-legend-swatch"
                  style={{ background: "var(--danger)" }}
                />
                Blocked
              </span>
              <span className="cs-legend-item">
                <span
                  className="cs-legend-swatch"
                  style={{ background: "var(--fork)" }}
                />
                Fork
              </span>
              <span
                className="cs-legend-item cs-mono"
                style={{
                  paddingLeft: "8px",
                  borderLeft: "1px solid var(--border-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                {branchSummary.stepCount} steps · {branchSummary.cachedCount}{" "}
                cached · {branchSummary.totalTokens} tok
              </span>
            </div>
          )}

          {!isTimelineLoaded ? (
            <div
              data-testid="empty-timeline-message"
              style={{
                height: "100%",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: "12px",
                padding: "24px",
                color: "var(--text-secondary)",
                fontSize: "14px",
                textAlign: "center",
              }}
            >
              <p>
                No timeline loaded. Import a fixture or click Load demo to
                inspect a run.
              </p>
              <button
                type="button"
                className="cs-btn cs-btn-primary"
                onClick={handleLoadDemo}
              >
                Load demo
              </button>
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
                color: "var(--text-secondary)",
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
              nodeTypes={nodeTypes}
              onNodeClick={onNodeClick}
              fitView
              fitViewOptions={{ padding: 0.25 }}
              minZoom={0.35}
              maxZoom={1.75}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={22}
                size={1.2}
                color={resolvedTheme === "dark" ? "#2c2c33" : "#d5d2c8"}
              />
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
        </div>

        {/* Bottom Timeline Ruler Dock */}
        <div className="cs-scrubber-dock">
          {primaryTicks.length > 0 && (
            <div
              className="cs-tick-track"
              role="group"
              aria-label="Quick tick selector"
            >
              {primaryTicks.map((t) => {
                const tickNode = tickMap.get(t)?.node;
                const isActive = t === selectedTick;
                const isFailed = tickNode?.gate_passed === false;
                const isCow = tickNode?.is_cached_cow === true;
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setIsPlaying(false);
                      selectTickWithMeasure(t);
                    }}
                    className={[
                      "cs-tick-pip",
                      isCow ? "cs-tick-pip--cow" : "",
                      isFailed ? "cs-tick-pip--failed" : "",
                      isActive ? "cs-tick-pip--active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    title={`T${t}${
                      isFailed
                        ? " (Guardrail Failed)"
                        : isCow
                        ? " (CoW Cached)"
                        : ""
                    }`}
                  >
                    T{t}
                  </button>
                );
              })}
            </div>
          )}

          <div className="cs-scrubber-controls">
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                className="cs-btn cs-btn-icon"
                aria-label="Previous tick"
                disabled={selectedTick <= minTick}
                onClick={() => {
                  setIsPlaying(false);
                  selectTickWithMeasure(Math.max(minTick, selectedTick - 1));
                }}
                title="Previous tick (←)"
              >
                ‹
              </button>

              <button
                type="button"
                className={`cs-btn ${isPlaying ? "cs-btn-primary" : ""}`}
                aria-label={isPlaying ? "Pause timeline" : "Play timeline"}
                onClick={() => {
                  if (!isPlaying && selectedTick >= maxTick) {
                    selectTickWithMeasure(minTick);
                  }
                  setIsPlaying((prev) => !prev);
                }}
                title={isPlaying ? "Pause playback" : "Play across ticks"}
              >
                {isPlaying ? "Pause" : "Play"}
              </button>

              <button
                type="button"
                className="cs-btn cs-btn-icon"
                aria-label="Next tick"
                disabled={selectedTick >= maxTick}
                onClick={() => {
                  setIsPlaying(false);
                  selectTickWithMeasure(Math.min(maxTick, selectedTick + 1));
                }}
                title="Next tick (→)"
              >
                ›
              </button>
            </div>

            <input
              type="range"
              min={minTick}
              max={maxTick}
              step={1}
              value={selectedTick}
              onChange={(e) => {
                setIsPlaying(false);
                selectTickWithMeasure(Number(e.target.value));
              }}
              aria-label="Timeline scrubber"
              style={{ flex: 1, minWidth: "140px", cursor: "pointer" }}
            />

            <span
              className="cs-mono"
              style={{
                fontWeight: 600,
                fontSize: "12.5px",
                color: "var(--text-primary)",
                minWidth: "74px",
                textAlign: "right",
              }}
            >
              T{selectedTick} / T{maxTick}
            </span>

            {firstFailedNode && (
              <button
                type="button"
                className="cs-btn"
                style={{
                  borderColor: "var(--danger-border)",
                  color: "var(--danger)",
                  background: "var(--danger-soft)",
                }}
                onClick={() => {
                  setIsPlaying(false);
                  selectTickWithMeasure(firstFailedNode.lamport_tick);
                }}
                title="Jump to blocked tick"
              >
                Jump to T{firstFailedNode.lamport_tick}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Right Side Inspector */}
      <aside data-testid="side-panel" className="timeline-side-panel">
        <div role="tablist" aria-label="Inspector panels" className="cs-tabs">
          <div
            className="cs-tab-slider"
            aria-hidden="true"
            style={{
              transform: `translateX(${activeTabIndex * 100}%)`,
            }}
          />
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
                className="cs-tab-btn"
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Details Tab */}
        <div
          role="tabpanel"
          aria-label="Details"
          className="cs-panel-body"
          style={{
            display: activeTab === "details" ? "flex" : "none",
          }}
        >
          <ErrorBoundary panelName="Details">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <h2
                style={{
                  fontSize: "15px",
                  fontWeight: 700,
                  margin: 0,
                  color: "var(--text-primary)",
                }}
              >
                Tick Details
              </h2>
              {selectedNode && (
                <span
                  className={
                    selectedNode.is_cached_cow
                      ? "cs-badge"
                      : selectedNode.gate_passed
                      ? "cs-badge cs-badge-live"
                      : "cs-badge cs-badge-danger"
                  }
                >
                  {!selectedNode.gate_passed
                    ? "Blocked"
                    : selectedNode.is_cached_cow
                    ? "CoW Cached"
                    : "Executed"}
                </span>
              )}
            </div>

            <div className="cs-telemetry-grid">
              <div className="cs-stat-tile">
                <span className="cs-stat-label">Tick</span>
                <span
                  className="cs-stat-value cs-mono"
                  data-testid="lamport_tick"
                >
                  {selectedNode?.lamport_tick ?? selectedTick}
                </span>
              </div>

              <div className="cs-stat-tile">
                <span className="cs-stat-label">Agent</span>
                <span className="cs-stat-value" data-testid="agent_id">
                  {selectedNode?.agent_id ?? "—"}
                </span>
              </div>

              <div className="cs-stat-tile">
                <span className="cs-stat-label">Token Cost</span>
                <span
                  className="cs-stat-value cs-mono"
                  data-testid="token_cost"
                >
                  {selectedNode?.token_cost !== undefined
                    ? selectedNode.token_cost
                    : ""}
                </span>
              </div>

              <div className="cs-stat-tile">
                <span className="cs-stat-label">Gate Passed</span>
                <span
                  className="cs-stat-value cs-mono"
                  data-testid="gate_passed"
                  style={{
                    color:
                      selectedNode === undefined
                        ? "var(--text-muted)"
                        : selectedNode.gate_passed
                        ? "var(--success)"
                        : "var(--danger)",
                  }}
                >
                  {selectedNode !== undefined
                    ? String(selectedNode.gate_passed)
                    : ""}
                </span>
              </div>
            </div>

            <div className="cs-card">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <span className="cs-stat-label">State Hash</span>
                <button
                  type="button"
                  className="cs-btn"
                  style={{
                    minHeight: "22px",
                    padding: "1px 8px",
                    fontSize: "11px",
                  }}
                  onClick={handleCopyHash}
                  disabled={!selectedNode?.state_hash && !snapshot?.state_hash}
                >
                  {copiedHash ? "Copied" : "Copy"}
                </button>
              </div>
              <code
                data-testid="state_hash"
                className="cs-mono"
                style={{
                  fontSize: "12px",
                  color: "var(--text-primary)",
                  wordBreak: "break-all",
                }}
              >
                {selectedNode?.state_hash ?? snapshot?.state_hash ?? ""}
              </code>
            </div>

            {snapshot?.prompt_input && (
              <div className="cs-card">
                <span className="cs-stat-label">Prompt Input</span>
                <div className="cs-code-box" style={{ maxHeight: "105px" }}>
                  {snapshot.prompt_input}
                </div>
              </div>
            )}

            <div className="cs-card">
              <span className="cs-stat-label">LLM Output</span>
              <div
                data-testid="llm_output"
                className="cs-code-box"
                style={{
                  color: snapshot ? "var(--text-primary)" : "var(--text-muted)",
                  fontStyle: snapshot ? "normal" : "italic",
                }}
              >
                {snapshot
                  ? snapshot.llm_output
                  : `No snapshot available for tick T${selectedTick}.`}
              </div>
            </div>

            {snapshot?.memory_blob_json !== undefined && (
              <details className="cs-card">
                <summary
                  style={{
                    cursor: "pointer",
                    fontSize: "12px",
                    fontWeight: 600,
                    color: "var(--text-secondary)",
                  }}
                >
                  Memory State (JSON)
                </summary>
                <pre
                  className="cs-code-box cs-mono"
                  style={{ marginTop: 6, fontSize: "11.5px" }}
                >
                  {JSON.stringify(snapshot.memory_blob_json, null, 2)}
                </pre>
              </details>
            )}

            {!selectedNode && (
              <div
                data-testid="missing-node-message"
                style={{
                  fontSize: "12px",
                  color: "var(--text-muted)",
                  fontStyle: "italic",
                }}
              >
                No node recorded at tick T{selectedTick}.
              </div>
            )}

            {selectedNode && (
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="cs-btn cs-btn-fork"
                  style={{ flex: 1 }}
                  onClick={() => setActiveTab("fork")}
                >
                  Fork at T{selectedTick}
                </button>
                <button
                  type="button"
                  className="cs-btn"
                  style={{ flex: 1 }}
                  onClick={handleCompareWithPrevious}
                >
                  Diff vs Prev
                </button>
              </div>
            )}
          </ErrorBoundary>
        </div>

        {/* Fork Tab */}
        <div
          role="tabpanel"
          aria-label="Fork"
          className="cs-panel-body"
          style={{ display: activeTab === "fork" ? "flex" : "none" }}
        >
          <ErrorBoundary panelName="Fork">
            <ForkPanel
              node={selectedNode}
              snapshot={snapshot}
              snapshots_by_tick={snapshotsByTick}
              selectedTick={selectedTick}
              locked_prng_seed={timeline.branch_info?.locked_prng_seed}
              onForked={handleForked}
            />
          </ErrorBoundary>
        </div>

        {/* Diff Tab */}
        <div
          role="tabpanel"
          aria-label="Diff"
          className="cs-panel-body"
          style={{ display: activeTab === "diff" ? "flex" : "none" }}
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

      <GuideModal open={isGuideOpen} onClose={() => setIsGuideOpen(false)} />
    </div>
  );
}
