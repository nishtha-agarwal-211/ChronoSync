import express, { type NextFunction, type Request, type Response } from "express";
import { commitRouter } from "./routes/commit.js";
import { forkRouter } from "./routes/fork.js";
import { timelineRouter } from "./routes/timeline.js";
import { diffsRouter } from "./routes/diffs.js";

export const app = express();
app.use(express.json({ limit: "10mb" }));
app.use("/api", commitRouter);
app.use("/api", forkRouter);
app.use("/api", timelineRouter);
app.use("/api", diffsRouter);

app.use((_req, res) => { res.status(404).json({ error: "not_found" }); });

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err?.type === "entity.parse.failed") {
    res.status(400).json({ error: "invalid_json" });
    return;
  }
  if (err?.type === "entity.too.large") {
    res.status(413).json({ error: "payload_too_large" });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "internal_error" });
});
