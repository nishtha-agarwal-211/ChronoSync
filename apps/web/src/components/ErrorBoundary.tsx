"use client";

import React from "react";

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  panelName?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export default class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "Unexpected rendering error.",
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error("Panel error:", error, info);
  }

  handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: "" });
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          data-testid="panel-error-boundary"
          style={{
            padding: "12px",
            backgroundColor: "#fef2f2",
            border: "1px solid #fca5a5",
            borderRadius: "6px",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            fontSize: "13px",
            color: "#991b1b",
          }}
        >
          <strong>
            {this.props.panelName
              ? `${this.props.panelName} panel encountered an error.`
              : "This panel encountered an error."}
          </strong>
          <span>{this.state.errorMessage}</span>
          <button
            type="button"
            aria-label="Try again"
            onClick={this.handleReset}
            style={{
              alignSelf: "flex-start",
              padding: "6px 12px",
              backgroundColor: "#ffffff",
              color: "#991b1b",
              border: "1px solid #fca5a5",
              borderRadius: "6px",
              fontSize: "12px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
