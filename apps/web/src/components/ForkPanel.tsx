"use client";

import React, { useState, useEffect, useMemo } from "react";
import Editor from "@monaco-editor/react";
import { TimelineNode, TimelineSnapshot } from "@/types/timeline";
import {
  forkBranch,
  ForkBranchRequest,
  ForkBranchResponse,
} from "@/lib/forkBranch";
import { useColorScheme } from "@/components/useColorScheme";

export interface ForkCreatedMeta {
  response: ForkBranchResponse;
  parentBranchId: string;
  forkTick: number;
  agentId: string;
  editedPrompt?: string;
  editedState?: Record<string, unknown>;
}

export interface ForkPanelProps {
  node?: TimelineNode | null;
  snapshot?: TimelineSnapshot | null;
  snapshots_by_tick?: Record<string | number, TimelineSnapshot>;
  selectedTick?: number;
  locked_prng_seed?: number | string;
  onForked?: (newBranchId: string, meta?: ForkCreatedMeta) => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default function ForkPanel({
  node,
  snapshot,
  snapshots_by_tick,
  selectedTick,
  locked_prng_seed,
  onForked,
}: ForkPanelProps) {
  const tick = node?.lamport_tick ?? selectedTick ?? 0;
  const agentId = node?.agent_id ?? "";
  const { resolvedTheme } = useColorScheme();

  const resolvedSnapshot = useMemo(() => {
    if (snapshot) return snapshot;
    if (snapshots_by_tick) {
      return snapshots_by_tick[tick] ?? snapshots_by_tick[String(tick)];
    }
    return undefined;
  }, [snapshot, snapshots_by_tick, tick]);

  const initialPrompt = useMemo(() => {
    if (typeof resolvedSnapshot?.prompt_input === "string") {
      return resolvedSnapshot.prompt_input;
    }
    return "";
  }, [resolvedSnapshot]);

  const initialStateJson = useMemo(() => {
    if (resolvedSnapshot?.memory_blob_json !== undefined) {
      try {
        return JSON.stringify(resolvedSnapshot.memory_blob_json, null, 2);
      } catch {
        return "{}";
      }
    }
    return "{}";
  }, [resolvedSnapshot]);

  const [editMode, setEditMode] = useState<"prompt" | "state">("prompt");
  const [editedPrompt, setEditedPrompt] = useState<string>(initialPrompt);
  const [editedStateJson, setEditedStateJson] =
    useState<string>(initialStateJson);
  const [branchName, setBranchName] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [forkResponse, setForkResponse] =
    useState<ForkBranchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEditedPrompt(initialPrompt);
    setEditedStateJson(initialStateJson);
    setForkResponse(null);
    setError(null);
  }, [initialPrompt, initialStateJson]);

  const handleFork = async () => {
    setError(null);

    const body: ForkBranchRequest = {
      parent_branch_id: node?.branch_id ?? "main",
      new_branch_name: branchName,
      fork_lamport_tick: tick,
      locked_prng_seed: locked_prng_seed ?? 1337,
    };

    if (editMode === "prompt") {
      body.edited_prompt = editedPrompt;
    } else {
      let parsedState: unknown;
      try {
        parsedState = JSON.parse(editedStateJson);
      } catch {
        setError("Edited state must be valid JSON.");
        return;
      }
      if (!isPlainObject(parsedState)) {
        setError("Edited state must be a JSON object.");
        return;
      }
      body.edited_state = parsedState;
    }

    setIsLoading(true);
    try {
      const res = await forkBranch(body);
      if (!res || typeof res.new_branch_id !== "string") {
        throw new Error("Received an unexpected fork response.");
      }
      setForkResponse(res);
      onForked?.(res.new_branch_id, {
        response: res,
        parentBranchId: body.parent_branch_id,
        forkTick: tick,
        agentId: agentId || "agent-1",
        editedPrompt: body.edited_prompt,
        editedState: body.edited_state,
      });
    } catch (err) {
      setForkResponse(null);
      setError(err instanceof Error ? err.message : "Failed to fork branch");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div
      data-testid="fork-panel"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <h3
          style={{
            fontSize: "15px",
            fontWeight: 700,
            margin: 0,
            color: "var(--text-primary)",
          }}
        >
          Fork Branch
        </h3>
        <span className="cs-badge cs-badge-fork cs-mono">
          {tick} cached · $0
        </span>
      </div>

      <div className="cs-telemetry-grid">
        <div className="cs-stat-tile">
          <span className="cs-stat-label">Fork Tick</span>
          <span className="cs-stat-value cs-mono" data-testid="fork_node_tick">
            {tick}
          </span>
        </div>

        <div className="cs-stat-tile">
          <span className="cs-stat-label">Agent</span>
          <span className="cs-stat-value" data-testid="fork_node_agent_id">
            {agentId || "—"}
          </span>
        </div>
      </div>

      <div
        role="group"
        aria-label="Fork edit target"
        className="cs-segmented"
      >
        <div
          className="cs-segmented-slider"
          aria-hidden="true"
          style={{
            transform: `translateX(${editMode === "prompt" ? 0 : 100}%)`,
          }}
        />
        <button
          type="button"
          data-testid="fork-mode-prompt"
          aria-label="Edit prompt"
          aria-pressed={editMode === "prompt"}
          onClick={() => {
            setEditMode("prompt");
            setError(null);
          }}
          className="cs-segmented-btn"
        >
          Edit Prompt
        </button>
        <button
          type="button"
          data-testid="fork-mode-state"
          aria-label="Edit state JSON"
          aria-pressed={editMode === "state"}
          onClick={() => {
            setEditMode("state");
            setError(null);
          }}
          className="cs-segmented-btn"
        >
          Edit State (JSON)
        </button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <strong style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
          {editMode === "prompt"
            ? "Prompt (edited_prompt):"
            : "State Blob (edited_state):"}
        </strong>
        <div
          data-testid={
            editMode === "prompt" ? "fork-prompt-editor" : "fork-state-editor"
          }
          style={{
            border: "1px solid var(--border-strong)",
            borderRadius: "7px",
            overflow: "hidden",
            background: "var(--bg-surface)",
          }}
        >
          <Editor
            height="185px"
            theme={resolvedTheme === "dark" ? "vs-dark" : "light"}
            language={editMode === "prompt" ? "markdown" : "json"}
            value={editMode === "prompt" ? editedPrompt : editedStateJson}
            onChange={(value) => {
              if (editMode === "prompt") setEditedPrompt(value ?? "");
              else setEditedStateJson(value ?? "");
            }}
            options={{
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

      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
        <label
          htmlFor="fork-branch-name"
          style={{
            fontSize: "12px",
            fontWeight: 600,
            color: "var(--text-secondary)",
          }}
        >
          Branch Name
        </label>
        <input
          id="fork-branch-name"
          type="text"
          placeholder={`fix-t${tick}`}
          aria-label="Branch name"
          data-testid="branch-name-input"
          value={branchName}
          onChange={(e) => setBranchName(e.target.value)}
          className="cs-input"
          style={{ width: "100%" }}
        />
      </div>

      <button
        type="button"
        onClick={handleFork}
        disabled={isLoading}
        aria-label="Fork from this step"
        data-testid="fork-button"
        className="cs-btn cs-btn-fork"
        style={{ width: "100%", minHeight: "34px" }}
      >
        {isLoading ? "Forking..." : "Fork from this step"}
      </button>

      {forkResponse && (
        <div
          data-testid="fork-response"
          className="cs-card"
          style={{
            background: "var(--success-soft)",
            borderColor: "var(--success-border)",
            color: "var(--success)",
            fontSize: "12.5px",
            fontWeight: 600,
          }}
        >
          <div>
            Forked: {forkResponse.cached_steps_copied ?? 0} steps cached, cost $
            {Number(forkResponse.replay_token_cost ?? 0).toFixed(2)}
          </div>
          <div
            data-testid="fork-source-badge"
            style={{
              fontSize: "11.5px",
              color:
                forkResponse.source === "api"
                  ? "var(--success)"
                  : "var(--warning)",
              fontWeight: 600,
            }}
          >
            Source:{" "}
            {forkResponse.source === "api" ? "Live API" : "Mock fallback"}
            {forkResponse.source === "mock" && forkResponse.fallback_reason
              ? ` (${forkResponse.fallback_reason})`
              : ""}
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          data-testid="fork-error"
          className="cs-badge cs-badge-danger"
          style={{
            padding: "8px 10px",
            borderRadius: "7px",
            whiteSpace: "normal",
          }}
        >
          {error}
        </div>
      )}
    </div>
  );
}
