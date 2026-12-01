"use client";

import React, { useState, useEffect, useMemo } from "react";
import Editor from "@monaco-editor/react";
import { TimelineNode, TimelineSnapshot } from "@/types/timeline";
import {
  forkBranch,
  ForkBranchRequest,
  ForkBranchResponse,
} from "@/lib/forkBranch";

export interface ForkPanelProps {
  node?: TimelineNode | null;
  snapshot?: TimelineSnapshot | null;
  snapshots_by_tick?: Record<string | number, TimelineSnapshot>;
  selectedTick?: number;
  locked_prng_seed?: number | string;
  onForked?: (newBranchId: string) => void;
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
      onForked?.(res.new_branch_id);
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
        borderTop: "1px solid #e2e8f0",
        paddingTop: 16,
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
        Fork Panel
      </h3>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 6,
          fontSize: "14px",
          color: "#1f2937",
        }}
      >
        <div>
          <strong style={{ color: "#475569" }}>tick:</strong>{" "}
          <span data-testid="fork_node_tick">{tick}</span>
        </div>

        <div>
          <strong style={{ color: "#475569" }}>agent_id:</strong>{" "}
          <span data-testid="fork_node_agent_id">{agentId}</span>
        </div>
      </div>

      <div
        role="group"
        aria-label="Fork edit target"
        style={{ display: "flex", gap: 6 }}
      >
        <button
          type="button"
          data-testid="fork-mode-prompt"
          aria-label="Edit prompt"
          aria-pressed={editMode === "prompt"}
          onClick={() => {
            setEditMode("prompt");
            setError(null);
          }}
          style={{
            flex: 1,
            padding: "6px 10px",
            borderRadius: "6px",
            border:
              editMode === "prompt"
                ? "1px solid #2563eb"
                : "1px solid #cbd5e1",
            backgroundColor: editMode === "prompt" ? "#eff6ff" : "#ffffff",
            color: editMode === "prompt" ? "#1d4ed8" : "#334155",
            fontSize: "12px",
            fontWeight: 600,
            cursor: "pointer",
          }}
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
          style={{
            flex: 1,
            padding: "6px 10px",
            borderRadius: "6px",
            border:
              editMode === "state"
                ? "1px solid #2563eb"
                : "1px solid #cbd5e1",
            backgroundColor: editMode === "state" ? "#eff6ff" : "#ffffff",
            color: editMode === "state" ? "#1d4ed8" : "#334155",
            fontSize: "12px",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Edit State (JSON)
        </button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <strong style={{ fontSize: "13px", color: "#475569" }}>
          {editMode === "prompt"
            ? "Prompt (edited_prompt):"
            : "State Blob (edited_state):"}
        </strong>
        <div
          data-testid={
            editMode === "prompt" ? "fork-prompt-editor" : "fork-state-editor"
          }
          style={{
            border: "1px solid #cbd5e1",
            borderRadius: "6px",
            overflow: "hidden",
          }}
        >
          <Editor
            height="180px"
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

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label
          htmlFor="fork-branch-name"
          style={{ fontSize: "13px", fontWeight: 600, color: "#475569" }}
        >
          Branch Name
        </label>
        <input
          id="fork-branch-name"
          type="text"
          placeholder="Enter branch name"
          aria-label="Branch name"
          data-testid="branch-name-input"
          value={branchName}
          onChange={(e) => setBranchName(e.target.value)}
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            border: "1px solid #cbd5e1",
            fontSize: "13px",
            boxSizing: "border-box",
            width: "100%",
          }}
        />
      </div>

      <button
        type="button"
        onClick={handleFork}
        disabled={isLoading}
        aria-label="Fork from this step"
        data-testid="fork-button"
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
        }}
      >
        Fork from this step
      </button>

      {forkResponse && (
        <div
          data-testid="fork-response"
          style={{
            fontSize: "13px",
            color: "#059669",
            fontWeight: 500,
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div>
            Forked: {forkResponse.cached_steps_copied ?? 0} steps cached, cost $
            {Number(forkResponse.replay_token_cost ?? 0).toFixed(2)}
          </div>
          <div
            data-testid="fork-source-badge"
            style={{
              fontSize: "12px",
              color: forkResponse.source === "api" ? "#166534" : "#92400e",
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
          style={{
            fontSize: "13px",
            color: "#dc2626",
            fontWeight: 500,
          }}
        >
          {error}
        </div>
      )}
    </div>
  );
}
