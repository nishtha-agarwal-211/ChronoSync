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
          className="cs-card"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor: "var(--danger-border)",
            color: "var(--danger)",
            fontSize: "13px",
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
            className="cs-btn"
            style={{
              alignSelf: "flex-start",
              borderColor: "var(--danger-border)",
              color: "var(--danger)",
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
