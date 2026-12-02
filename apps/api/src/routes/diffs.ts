import { Router, type Request, type Response } from "express";
import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../db.js";
import { computePatches, type Rfc6902Patch } from "./jsonPatch.js";

export const diffsRouter = Router();

function toInputJson(
  value: unknown
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput {
  if (value === undefined) return Prisma.DbNull;
  if (value === null) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
}

function formatStoredPatch(p: {
  op: string;
  path: string;
  oldValue: Prisma.JsonValue | null;
  newValue: Prisma.JsonValue | null;
}): Rfc6902Patch {
  const op =
    p.op === "add" || p.op === "remove" || p.op === "replace"
      ? p.op
      : "replace";

  if (op === "add") {
    return { op, path: p.path, new_value: p.newValue };
  }
  if (op === "remove") {
    return { op, path: p.path, old_value: p.oldValue };
  }
  return {
    op,
    path: p.path,
    old_value: p.oldValue,
    new_value: p.newValue,
  };
}

diffsRouter.post("/diffs/compare", async (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown> | undefined;
  const leftStateHash = body?.left_state_hash;
  const rightStateHash = body?.right_state_hash;

  if (
    typeof leftStateHash !== "string" ||
    leftStateHash.length === 0 ||
    typeof rightStateHash !== "string" ||
    rightStateHash.length === 0
  ) {
    res.status(400).json({ error: "invalid_body" });
    return;
  }

  const where = { leftStateHash_rightStateHash: { leftStateHash, rightStateHash } };
  const include = { patches: { orderBy: { patchIdx: "asc" } } } as const;
  const existing = await prisma.stateDiff.findUnique({ where, include });
  if (existing) {
    res.status(200).json({
      diff_id: existing.diffId,
      vector_cosine_distance: existing.vectorCosineDistance,
      rfc6902_patches: existing.patches.map(formatStoredPatch),
    });
    return;
  }

  let vector_cosine_distance: number | null = 0;
  let rfc6902_patches: Rfc6902Patch[] = [];
  if (leftStateHash === rightStateHash) {
    // Verify the foreign key without fetching the snapshot blob.
    const snapshot = await prisma.stateSnapshot.findUnique({
      where: { stateHash: leftStateHash },
      select: { stateHash: true },
    });
    if (!snapshot) {
      res.status(404).json({ error: "snapshot_not_found" });
      return;
    }
  } else {
    const [snapshots] = await prisma.$queryRaw<Array<{
      left_blob: string;
      right_blob: string;
      distance: number | null;
    }>>`
      SELECT a."memory_blob_json"::text AS left_blob,
             b."memory_blob_json"::text AS right_blob,
             NULLIF(a."embedding_vector" <=> b."embedding_vector", 'NaN'::float8) AS distance
      FROM "state_snapshots" a CROSS JOIN "state_snapshots" b
      WHERE a."state_hash" = ${leftStateHash}
        AND b."state_hash" = ${rightStateHash}
    `;
    if (!snapshots) {
      res.status(404).json({ error: "snapshot_not_found" });
      return;
    }
    const { distance, left_blob, right_blob } = snapshots;
    vector_cosine_distance = distance !== null && Number.isFinite(distance)
      ? Math.min(1, Math.max(0, distance))
      : null;
    rfc6902_patches = computePatches(JSON.parse(left_blob), JSON.parse(right_blob));
  }

  try {
    const { diffId } = await prisma.stateDiff.create({
      data: {
        leftStateHash,
        rightStateHash,
        vectorCosineDistance: vector_cosine_distance,
        patches: {
          createMany: {
            data: rfc6902_patches.map((patch, idx) => ({
              patchIdx: idx,
              op: patch.op,
              path: patch.path,
              oldValue: toInputJson(patch.old_value),
              newValue: toInputJson(patch.new_value),
            })),
          },
        },
      },
      select: { diffId: true },
    });
    res.status(200).json({
      diff_id: diffId,
      vector_cosine_distance,
      rfc6902_patches,
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
      throw error;
    }
    // A concurrent request committed the same ordered pair.
    const winner = await prisma.stateDiff.findUniqueOrThrow({ where, include });
    res.status(200).json({
      diff_id: winner.diffId,
      vector_cosine_distance: winner.vectorCosineDistance,
      rfc6902_patches: winner.patches.map(formatStoredPatch),
    });
  }
});
