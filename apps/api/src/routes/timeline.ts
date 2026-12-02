import { Router, type Request, type Response } from "express";
import { prisma } from "../db.js";
import {
  buildEdges,
  buildNodes,
  buildSnapshotsByTick,
  serializeBranchInfo,
} from "./timelineBuilder.js";

export const timelineRouter = Router();

timelineRouter.get("/branches", async (_req: Request, res: Response) => {
  try {
    const branches = await prisma.branch.findMany({
      orderBy: [{ name: "asc" }, { createdAt: "asc" }],
      select: {
        branchId: true,
        name: true,
        parentBranchId: true,
        forkLamportTick: true,
      },
    });
    res.status(200).json(
      branches.map((b) => ({
        branch_id: b.branchId,
        name: b.name ?? "",
        parent_branch_id: b.parentBranchId,
        fork_lamport_tick: b.forkLamportTick,
      }))
    );
  } catch (err) {
    console.error("Failed to list branches:", err);
    res.status(500).json({ error: "failed_to_list_branches" });
  }
});

timelineRouter.get("/branches/:id/timeline", async (req: Request, res: Response) => {
  const branchId = String(req.params.id);
  if (!branchId) {
    res.status(400).json({ error: "missing_branch_id" });
    return;
  }

  const branch = await prisma.branch.findUnique({
    where: { branchId },
  });

  if (!branch) {
    res.status(404).json({ error: "branch_not_found" });
    return;
  }

  const branchSteps = await prisma.branchStepMap.findMany({
    where: { branchId },
    orderBy: { lamportTick: "asc" },
    include: {
      node: {
        include: {
          guardrail: {
            select: {
              gatePassed: true,
            },
          },
          snapshot: {
            select: {
              memoryBlobJson: true,
            },
          },
        },
      },
    },
  });

  const branch_info = serializeBranchInfo(branch);
  const nodes = buildNodes(branchSteps);
  const edges = buildEdges(nodes);
  const snapshots_by_tick = buildSnapshotsByTick(branchSteps);

  res.status(200).json({
    branch_info,
    nodes,
    edges,
    snapshots_by_tick,
  });
});

timelineRouter.get("/branches/:id/events", async (req: Request, res: Response) => {
  const branchId = String(req.params.id);
  if (!branchId) {
    res.status(400).json({ error: "missing_branch_id" });
    return;
  }

  const branch = await prisma.branch.findUnique({
    where: { branchId },
    select: { branchId: true },
  });

  if (!branch) {
    res.status(404).json({ error: "branch_not_found" });
    return;
  }

  const initialAgg = await prisma.branchStepMap.aggregate({
    where: { branchId },
    _max: { lamportTick: true },
  });
  let lastMaxTick = initialAgg._max.lamportTick ?? -1;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  let closed = false;
  let polling = false;

  const pollTimer = setInterval(async () => {
    if (closed || polling) return;
    polling = true;
    try {
      const agg = await prisma.branchStepMap.aggregate({
        where: { branchId },
        _max: { lamportTick: true },
      });
      const currentMax = agg._max.lamportTick;
      if (!closed && currentMax !== null && currentMax > lastMaxTick) {
        lastMaxTick = currentMax;
        res.write(
          `event: timeline-updated\ndata: ${JSON.stringify({
            branch_id: branchId,
            lamport_tick: currentMax,
          })}\n\n`
        );
      }
    } catch {
      // Keep stream alive across transient polling errors.
    } finally {
      polling = false;
    }
  }, 2000);

  const heartbeatTimer = setInterval(() => {
    if (!closed) {
      res.write(": heartbeat\n\n");
    }
  }, 15000);

  req.on("close", () => {
    closed = true;
    clearInterval(pollTimer);
    clearInterval(heartbeatTimer);
    res.end();
  });
});
