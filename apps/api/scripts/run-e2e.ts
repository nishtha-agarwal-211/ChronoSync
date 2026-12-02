import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { app } from "../src/app.js";
import { prisma } from "../src/db.js";

function runPythonE2E(apiUrl: string): Promise<string> {
  const interceptorRoot = path.resolve(import.meta.dirname, "../../../packages/interceptor");
  return new Promise((resolve, reject) => {
    const child = spawn(
      "python3",
      ["-m", "interceptor.examples.live_e2e", "--api-url", apiUrl],
      {
        env: { ...process.env, PYTHONPATH: interceptorRoot },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(new Error(`Python E2E exited with ${code}:\n${stderr}`));
      }
    });
  });
}

const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const port = (server.address() as AddressInfo).port;
const apiUrl = `http://127.0.0.1:${port}`;

try {
  const stdout = await runPythonE2E(apiUrl);
  const summary = JSON.parse(stdout) as {
    cached_steps_copied: number;
    outbound_steps_after_fork: number[];
    diff_id: string;
    patch_count: number;
  };
  assert.equal(summary.cached_steps_copied, 4);
  assert.deepEqual(summary.outbound_steps_after_fork, [5, 6]);
  assert.ok(summary.diff_id.length > 0);
  assert.ok(summary.patch_count >= 1);
  console.log("PASS  live_e2e:", stdout.trim());
} finally {
  server.close();
  await prisma.$disconnect();
}
