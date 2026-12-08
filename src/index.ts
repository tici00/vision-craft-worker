import "dotenv/config";
import express from "express";
import fs from "node:fs/promises";
import healthRouter from "./routes/health.js";
import { requireWorkerToken } from "./services/auth.js";
import mediaRouter from "./routes/media.js";
import { getOutputDir } from "./services/storage-paths.js";
import { resumeInterruptedRenderJobs } from "./services/render-job.js";
import { resumeInterruptedFrameJobs } from "./services/frame-job.js";

const app = express();
const port = Number(process.env.PORT || 10000);
const tempDir = process.env.TEMP_DIR || "/tmp/vision-craft";

await fs.mkdir(tempDir, { recursive: true });
await fs.mkdir(getOutputDir(), { recursive: true });

app.use(express.json({ limit: "2mb" }));
app.use("/health", healthRouter);
app.use("/media", requireWorkerToken, express.static(getOutputDir(), { dotfiles: "deny", fallthrough: false, index: false }));
app.use("/", mediaRouter);

resumeInterruptedRenderJobs();
resumeInterruptedFrameJobs();

app.listen(port, "0.0.0.0", () => {
  console.log(`Vision Craft Worker rodando na porta ${port}`);
});
