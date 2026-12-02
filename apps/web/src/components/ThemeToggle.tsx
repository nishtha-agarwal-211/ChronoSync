"use client";

import React from "react";
import {
  useColorScheme,
  type ColorSchemePreference,
} from "@/components/useColorScheme";

export default function ThemeToggle() {
  const { preference, resolvedTheme, systemTheme, setPreference } =
    useColorScheme();

  const handleToggle = () => {
    const nextResolved = resolvedTheme === "dark" ? "light" : "dark";
    const nextPref: ColorSchemePreference =
      nextResolved === systemTheme ? "light dark" : nextResolved;
    setPreference(nextPref);
  };

  const isDark = resolvedTheme === "dark";

  return (
    <button
      type="button"
      onClick={handleToggle}
      className="cs-btn cs-btn-icon"
      aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
      title={
        preference === "light dark"
          ? `Theme: System (${resolvedTheme}) — click to switch`
          : `Theme: ${preference} — click to switch`
      }
      data-testid="theme-toggle"
    >
      {isDark ? (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" />
          <path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" />
          <path d="m19.07 4.93-1.41 1.41" />
        </svg>
      ) : (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>
      )}
    </button>
  );
}
