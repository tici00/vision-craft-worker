import path from "node:path";
import { getWorkerDataDir } from "./job-store.js";

const tempDir = process.env.TEMP_DIR || "/tmp/vision-craft";

export function getOutputDir() {
  return path.join(getWorkerDataDir() ?? tempDir, "outputs");
}

export function getUploadDir() {
  return path.join(tempDir, "uploads");
}

export function getJobTempDir(jobId: string) {
  return path.join(tempDir, "jobs", jobId);
}

export function getPersistenceStatus() {
  return { enabled: Boolean(getWorkerDataDir()), directory: getWorkerDataDir() };
}
