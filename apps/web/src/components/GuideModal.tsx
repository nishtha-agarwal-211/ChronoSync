"use client";

import React, { useEffect, useRef } from "react";

export interface GuideModalProps {
  open: boolean;
  onClose: () => void;
}

export default function GuideModal({ open, onClose }: GuideModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className="cs-dialog"
      aria-labelledby="guide-dialog-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) {
          onClose();
        }
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "14px 18px",
          borderBottom: "1px solid var(--border-subtle)",
          background: "var(--bg-elevated)",
        }}
      >
        <div>
          <h2
            id="guide-dialog-title"
            style={{ fontSize: "15px", fontWeight: 700, margin: 0 }}
          >
            Shortcuts &amp; Concepts
          </h2>
        </div>
        <button
          type="button"
          className="cs-btn cs-btn-icon"
          aria-label="Close guide"
          onClick={onClose}
        >
          ✕
        </button>
      </div>

      <div
        style={{
          padding: "16px 18px",
          display: "flex",
          flexDirection: "column",
          gap: "12px",
          fontSize: "13px",
          lineHeight: 1.5,
          color: "var(--text-secondary)",
          maxHeight: "70vh",
          overflowY: "auto",
        }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "auto 1fr",
            gap: "8px 14px",
            alignItems: "baseline",
          }}
        >
          <span className="cs-mono" style={{ fontWeight: 700, color: "var(--text-primary)" }}>
            Scrub
          </span>
          <span>
            Drag the timeline ruler, click any <code>T#</code> notch, or press{" "}
            <kbd className="cs-kbd">←</kbd> <kbd className="cs-kbd">→</kbd>{" "}
            <kbd className="cs-kbd">Home</kbd> <kbd className="cs-kbd">End</kbd>.
          </span>

          <span className="cs-mono" style={{ fontWeight: 700, color: "var(--text-primary)" }}>
            CoW Prefix
          </span>
          <span>
            Dashed nodes are Copy-on-Write cached steps reused from a parent branch at $0 replay cost.
          </span>

          <span className="cs-mono" style={{ fontWeight: 700, color: "var(--text-primary)" }}>
            Guardrail
          </span>
          <span>
            Red nodes mark where the AST/VFS gate paused execution before an unsafe write hit disk.
          </span>

          <span className="cs-mono" style={{ fontWeight: 700, color: "var(--text-primary)" }}>
            Compare
          </span>
          <span>
            Click two nodes in the graph to assign Left and Right snapshots, then inspect patches in Diff.
          </span>
        </div>
      </div>

      <div
        style={{
          padding: "11px 18px",
          borderTop: "1px solid var(--border-subtle)",
          display: "flex",
          justifyContent: "flex-end",
          background: "var(--bg-elevated)",
        }}
      >
        <button type="button" className="cs-btn cs-btn-primary" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
