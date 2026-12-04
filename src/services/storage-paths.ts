import fs from "node:fs";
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
  const directory = getWorkerDataDir();
  if (!directory) return { enabled: false, directory: null };
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.accessSync(directory, fs.constants.R_OK | fs.constants.W_OK);
    return { enabled: true, directory };
  } catch {
    return { enabled: false, directory };
  }
}
