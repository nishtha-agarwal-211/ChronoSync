"use client";

import { useEffect, useState } from "react";

export type ColorSchemePreference = "light dark" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "color-scheme";

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || !window.matchMedia) {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function readMetaPreference(): ColorSchemePreference {
  if (typeof document === "undefined") return "light dark";
  const content = document
    .querySelector('meta[name="color-scheme"]')
    ?.getAttribute("content");
  if (content === "light" || content === "dark") {
    return content;
  }
  return "light dark";
}

export function setColorSchemePreference(pref: ColorSchemePreference): void {
  if (typeof document !== "undefined") {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute("content", pref);
    }
  }
  try {
    if (pref === "light dark") {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, pref);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("chronosync-theme-change"));
  }
}

export function useColorScheme(): {
  preference: ColorSchemePreference;
  resolvedTheme: ResolvedTheme;
  systemTheme: ResolvedTheme;
  setPreference: (pref: ColorSchemePreference) => void;
} {
  const [preference, setPreferenceState] = useState<ColorSchemePreference>("light dark");
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>("light");

  useEffect(() => {
    setPreferenceState(readMetaPreference());
    setSystemTheme(getSystemTheme());

    const mediaQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
    const handleMediaChange = (e: MediaQueryListEvent) => {
      setSystemTheme(e.matches ? "dark" : "light");
    };
    mediaQuery?.addEventListener?.("change", handleMediaChange);

    const handleStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        const next: ColorSchemePreference =
          e.newValue === "light" || e.newValue === "dark"
            ? e.newValue
            : "light dark";
        const meta = document.querySelector('meta[name="color-scheme"]');
        meta?.setAttribute("content", next);
        setPreferenceState(next);
      }
    };

    const handleCustomChange = () => {
      setPreferenceState(readMetaPreference());
    };

    window.addEventListener("storage", handleStorage);
    window.addEventListener("chronosync-theme-change", handleCustomChange);

    return () => {
      mediaQuery?.removeEventListener?.("change", handleMediaChange);
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("chronosync-theme-change", handleCustomChange);
    };
  }, []);

  const resolvedTheme: ResolvedTheme =
    preference === "light dark" ? systemTheme : preference;

  const setPreference = (pref: ColorSchemePreference) => {
    setColorSchemePreference(pref);
    setPreferenceState(pref);
  };

  return { preference, resolvedTheme, systemTheme, setPreference };
}
