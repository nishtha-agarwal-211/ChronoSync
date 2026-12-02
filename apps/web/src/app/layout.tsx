import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ChronoSync — Deterministic Agent Debugger",
  description:
    "Local-first deterministic time-travel debugger, Copy-on-Write execution sandbox, and anti-bloat engine for multi-agent AI workflows.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
