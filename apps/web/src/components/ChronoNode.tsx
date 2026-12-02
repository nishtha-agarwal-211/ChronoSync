"use client";

import React, { memo } from "react";
import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import { TimelineNode } from "@/types/timeline";

export interface ChronoNodeData extends TimelineNode, Record<string, unknown> {
  isSelected: boolean;
  isPrimaryBranch: boolean;
  isDiffLeft: boolean;
  isDiffRight: boolean;
  stepSummary?: string;
  animDelayMs?: number;
}

export type ChronoFlowNode = Node<ChronoNodeData, "chrono">;

function ChronoNodeComponent({ data }: NodeProps<ChronoFlowNode>) {
  const {
    lamport_tick,
    agent_id,
    state_hash,
    token_cost,
    is_cached_cow,
    gate_passed,
    isSelected,
    isPrimaryBranch,
    isDiffLeft,
    isDiffRight,
    stepSummary,
    animDelayMs = 0,
  } = data;

  const shortHash = state_hash ? state_hash.slice(0, 6) : "—";

  const classes = [
    "cs-node",
    is_cached_cow ? "cs-node--cached" : "",
    !isPrimaryBranch ? "cs-node--fork" : "",
    !gate_passed ? "cs-node--failed" : "",
    isSelected ? "cs-node--selected" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const statusLabel = !gate_passed
    ? "BLOCKED"
    : is_cached_cow
    ? "CoW"
    : "OK";

  const statusClass = !gate_passed
    ? "cs-node-status-pill cs-node-status-pill--fail"
    : is_cached_cow
    ? "cs-node-status-pill cs-node-status-pill--cow"
    : "cs-node-status-pill cs-node-status-pill--ok";

  return (
    <div
      className={classes}
      style={{ animationDelay: `${Math.min(animDelayMs, 240)}ms` }}
      title={stepSummary ? `T${lamport_tick}: ${stepSummary}` : `T${lamport_tick} · ${agent_id}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        style={{
          width: 7,
          height: 7,
          background: !gate_passed
            ? "var(--danger)"
            : isSelected
            ? "var(--accent)"
            : "var(--border-strong)",
          border: "1.5px solid var(--bg-surface)",
        }}
      />

      <div className="cs-node-header">
        <span className="cs-node-tick">
          <span>T{lamport_tick}</span>
          {!isPrimaryBranch && (
            <span
              style={{
                fontSize: "9px",
                padding: "1px 4px",
                borderRadius: "3px",
                background: "var(--fork-soft)",
                color: "var(--fork)",
                fontWeight: 700,
              }}
            >
              FORK
            </span>
          )}
        </span>
        <span className={statusClass}>{statusLabel}</span>
      </div>

      <div className="cs-node-summary">
        {stepSummary || agent_id}
      </div>

      <div className="cs-node-meta">
        <span>{agent_id} · #{shortHash}</span>
        <span>{is_cached_cow ? "$0" : `${token_cost ?? 0} tok`}</span>
      </div>

      {(isDiffLeft || isDiffRight) && (
        <div className="cs-node-diff-badges">
          <span
            className="cs-diff-chip"
            data-testid={
              isDiffLeft && isDiffRight
                ? "diff-both-badge"
                : isDiffLeft
                ? "diff-left-badge"
                : "diff-right-badge"
            }
          >
            {isDiffLeft && isDiffRight
              ? "LEFT / RIGHT"
              : isDiffLeft
              ? "LEFT"
              : "RIGHT"}
          </span>
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        style={{
          width: 7,
          height: 7,
          background: !gate_passed
            ? "var(--danger)"
            : isSelected
            ? "var(--accent)"
            : "var(--border-strong)",
          border: "1.5px solid var(--bg-surface)",
        }}
      />
    </div>
  );
}

export default memo(ChronoNodeComponent);
