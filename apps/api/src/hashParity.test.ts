import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { sha256Hex } from "./canonical.js";

const raw = [
  '{"x":1.0,"y":0.5}',
  '{"a":1,"b":[1,2,{"c":"é"}]}',
  '{"10":1,"2":2}',
  '{"s":"a\\nb \\"q\\" \\u2028"}',
  '{"e":"😀","n":null,"t":true}',
  '{"neg":-0.0,"big":12345678901234}',
];

test("Python state_hash == Node sha256Hex", () => {
  const py = `
import sys, json
from interceptor.services.hasher import state_hash
print(json.dumps([state_hash(json.loads(s)) for s in json.load(sys.stdin)]))`;
  const interceptorRoot = path.resolve(import.meta.dirname, "../../../packages/interceptor");
  const out = JSON.parse(
    execFileSync("python3", ["-c", py], {
      input: JSON.stringify(raw),
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: interceptorRoot },
    }),
  ) as string[];
  raw.forEach((s, i) => assert.equal(out[i], sha256Hex(JSON.parse(s)), s));
});
