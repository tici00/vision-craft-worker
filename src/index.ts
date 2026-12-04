import "dotenv/config";
import express from "express";
import fs from "node:fs/promises";
import healthRouter from "./routes/health.js";
import mediaRouter from "./routes/media.js";
import { getOutputDir } from "./services/storage-paths.js";
import { resumeInterruptedRenderJobs } from "./services/render-job.js";
import { cleanupExpiredVisionFrameJobs, resumeInterruptedVisionFrameJobs } from "./services/vision-frame-job.js";

const app = express();
const port = Number(process.env.PORT || 10000);
const tempDir = process.env.TEMP_DIR || "/tmp/vision-craft";

await fs.mkdir(tempDir, { recursive: true });
await fs.mkdir(getOutputDir(), { recursive: true });

app.use(express.json({ limit: "2mb" }));
app.use("/health", healthRouter);
app.use("/media", express.static(getOutputDir()));
app.use("/", mediaRouter);

resumeInterruptedRenderJobs();
resumeInterruptedVisionFrameJobs();
await cleanupExpiredVisionFrameJobs();
setInterval(() => {
  void cleanupExpiredVisionFrameJobs().catch((error) => {
    console.error(`[vision-job] retention cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}, 6 * 60 * 60 * 1000).unref();

app.listen(port, "0.0.0.0", () => {
  console.log(`Vision Craft Worker rodando na porta ${port}`);
});
