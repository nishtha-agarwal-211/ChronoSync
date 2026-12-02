import test from "node:test";
import assert from "node:assert/strict";
import { computePatches } from "./jsonPatch.js";

test("identical objects return an empty array", () => {
  const a = { model: "gpt-4", temp: 0.2, nested: { ok: true, items: [1, 2] } };
  const b = { model: "gpt-4", temp: 0.2, nested: { ok: true, items: [1, 2] } };
  assert.deepEqual(computePatches(a, b), []);
});

test("changed value returns replace", () => {
  const patches = computePatches({ temp: 0.2 }, { temp: 0.7 });
  assert.deepEqual(patches, [
    {
      op: "replace",
      path: "/temp",
      old_value: 0.2,
      new_value: 0.7,
    },
  ]);
});

test("added key returns add", () => {
  const patches = computePatches({ a: 1 }, { a: 1, b: "hello" });
  assert.deepEqual(patches, [
    {
      op: "add",
      path: "/b",
      new_value: "hello",
    },
  ]);
});

test("removed key returns remove", () => {
  const patches = computePatches({ a: 1, legacy: true }, { a: 1 });
  assert.deepEqual(patches, [
    {
      op: "remove",
      path: "/legacy",
      old_value: true,
    },
  ]);
});

test("nested objects produce deep paths and escape pointer characters", () => {
  const left = {
    meta: { "a/b": 1, "c~d": "keep", inner: { flag: false, drop: "x" } },
  };
  const right = {
    meta: { "a/b": 2, "c~d": "keep", inner: { flag: true, extra: 42 } },
  };
  assert.deepEqual(computePatches(left, right), [
    { op: "replace", path: "/meta/a~1b", old_value: 1, new_value: 2 },
    { op: "replace", path: "/meta/inner/flag", old_value: false, new_value: true },
    { op: "remove", path: "/meta/inner/drop", old_value: "x" },
    { op: "add", path: "/meta/inner/extra", new_value: 42 },
  ]);
});

test("arrays handle element replace, add, remove, and nested objects", () => {
  assert.deepEqual(
    computePatches({ arr: [1, 2] }, { arr: [1, 3, 4] }),
    [
      { op: "replace", path: "/arr/1", old_value: 2, new_value: 3 },
      { op: "add", path: "/arr/2", new_value: 4 },
    ]
  );

  assert.deepEqual(
    computePatches({ arr: [{ x: 1 }, "b", "c"] }, { arr: [{ x: 2 }] }),
    [
      { op: "replace", path: "/arr/0/x", old_value: 1, new_value: 2 },
      { op: "remove", path: "/arr/2", old_value: "c" },
      { op: "remove", path: "/arr/1", old_value: "b" },
    ]
  );
});
