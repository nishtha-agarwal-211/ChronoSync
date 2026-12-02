export interface Rfc6902Patch {
  op: "add" | "remove" | "replace";
  path: string;
  old_value?: unknown;
  new_value?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeJsonPointer(segment: string | number): string {
  return String(segment).replace(/~/g, "~0").replace(/\//g, "~1");
}

export function computePatches(
  left: unknown,
  right: unknown,
  path: string = ""
): Rfc6902Patch[] {
  if (Object.is(left, right)) {
    return [];
  }

  if (Array.isArray(left) && Array.isArray(right)) {
    const patches: Rfc6902Patch[] = [];
    const minLen = Math.min(left.length, right.length);
    for (let i = 0; i < minLen; i++) {
      patches.push(...computePatches(left[i], right[i], `${path}/${i}`));
    }
    for (let i = minLen; i < right.length; i++) {
      patches.push({
        op: "add",
        path: `${path}/${i}`,
        new_value: right[i],
      });
    }
    for (let i = left.length - 1; i >= minLen; i--) {
      patches.push({
        op: "remove",
        path: `${path}/${i}`,
        old_value: left[i],
      });
    }
    return patches;
  }

  if (isPlainObject(left) && isPlainObject(right)) {
    const patches: Rfc6902Patch[] = [];
    for (const key of Object.keys(left)) {
      const nextPath = `${path}/${escapeJsonPointer(key)}`;
      if (!(key in right)) {
        patches.push({
          op: "remove",
          path: nextPath,
          old_value: left[key],
        });
      } else {
        patches.push(...computePatches(left[key], right[key], nextPath));
      }
    }
    for (const key of Object.keys(right)) {
      if (!(key in left)) {
        patches.push({
          op: "add",
          path: `${path}/${escapeJsonPointer(key)}`,
          new_value: right[key],
        });
      }
    }
    return patches;
  }

  return [
    {
      op: "replace",
      path: path || "/",
      old_value: left,
      new_value: right,
    },
  ];
}
