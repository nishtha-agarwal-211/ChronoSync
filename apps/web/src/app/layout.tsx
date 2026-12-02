import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ChronoSync — Time-Travel Debugger for AI Agents",
  description:
    "Deterministic time-travel debugging, zero-cost Copy-on-Write branching, and AST/VFS guardrails for multi-agent AI workflows.",
};

const themeInitScript = `
(function () {
  try {
    var stored = localStorage.getItem("color-scheme");
    var value = stored === "light" || stored === "dark" ? stored : "light dark";
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute("content", value);
    }
  } catch (e) {}
})();
`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
