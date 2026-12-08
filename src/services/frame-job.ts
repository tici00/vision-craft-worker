import fs from "node:fs/promises";
import path from "node:path";
import { v4 as uuid } from "uuid";
import { downloadVideo } from "./download.js";
import { extractVideoFrames } from "./ffmpeg.js";
import { findJob, listJobs, saveJob, updateJob } from "./job-store.js";
import { getJobTempDir, getOutputDir } from "./storage-paths.js";

type FrameJobStatus = "queued" | "downloading" | "extracting" | "completed" | "failed";
type FrameRecord = { fileName: string; timestampSeconds: number };
type FrameJob = {
  id: string;
  kind: "frame";
  requestKey: string;
  sourceUrl: string;
  status: FrameJobStatus;
  progress: number;
  intervalSeconds: number;
  maxFrames: number;
  createdAt: string;
  updatedAt: string;
  frames: FrameRecord[];
  error?: string;
};

let frameQueue = Promise.resolve();

function frameDir(id: string) {
  return path.join(getOutputDir(), "frame-jobs", id);
}

function publicFrameJob(job: FrameJob) {
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    error: job.error ?? null,
    frames: job.status === "completed" ? job.frames : [],
  };
}

function enqueue(job: FrameJob, videoUrl: string) {
  frameQueue = frameQueue.catch(() => {}).then(() => processFrameJob(job, videoUrl));
}

export function getFrameJob(id: string) {
  return findJob<FrameJob>(id);
}

export function createFrameJob(
  videoUrl: string,
  intervalSeconds: number,
  maxFrames: number,
  requestKey: string,
) {
  if (!videoUrl) throw new Error("Informe videoUrl.");
  let parsed: URL;
  try { parsed = new URL(videoUrl); } catch { throw new Error("A URL do vídeo é inválida."); }
  if (parsed.protocol !== "https:") throw new Error("A URL do vídeo precisa usar HTTPS.");
  if (!requestKey || requestKey.length > 200) throw new Error("Informe um requestKey válido.");
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 300) {
    throw new Error("O intervalo deve ficar entre 5 e 300 segundos.");
  }
  if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 12) {
    throw new Error("A quantidade máxima deve ficar entre 1 e 12 frames.");
  }

  const existing = listJobs<FrameJob>().find((item) => item.kind === "frame" && item.requestKey === requestKey && item.status !== "failed");
  if (existing) return existing;

  const now = new Date().toISOString();
  const job: FrameJob = {
    id: uuid(), kind: "frame", requestKey, sourceUrl: parsed.toString(), status: "queued", progress: 0,
    intervalSeconds, maxFrames, createdAt: now, updatedAt: now, frames: [],
  };
  saveJob(job);
  enqueue(job, parsed.toString());
  return job;
}

async function processFrameJob(job: FrameJob, videoUrl: string) {
  const tempDir = getJobTempDir(`frame-source-${job.id}`);
  const outputDir = frameDir(job.id);
  try {
    job.status = "downloading";
    job.updatedAt = new Date().toISOString();
    updateJob(job);
    await fs.mkdir(outputDir, { recursive: true });
    const sourceFile = await downloadVideo(videoUrl, tempDir);

    job.status = "extracting";
    job.progress = 40;
    job.updatedAt = new Date().toISOString();
    updateJob(job);
    const extracted = await extractVideoFrames(sourceFile, outputDir, job.intervalSeconds, job.maxFrames);
    if (!extracted.length) throw new Error("Nenhum frame foi extraído do vídeo.");

    job.frames = extracted;
    job.status = "completed";
    job.progress = 100;
    job.updatedAt = new Date().toISOString();
    updateJob(job);
  } catch (error) {
    job.status = "failed";
    job.error = error instanceof Error ? error.message : "Falha ao extrair frames.";
    job.updatedAt = new Date().toISOString();
    updateJob(job);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function readFrameJobFrames(id: string) {
  const job = getFrameJob(id);
  if (!job || job.status !== "completed") throw new Error("Frames ainda não estão disponíveis.");
  return Promise.all(job.frames.map(async (frame) => ({
    timestampSeconds: frame.timestampSeconds,
    mimeType: "image/jpeg" as const,
    data: (await fs.readFile(path.join(frameDir(id), frame.fileName))).toString("base64"),
  })));
}

export function resumeInterruptedFrameJobs() {
  let resumed = 0;
  for (const job of listJobs<FrameJob>()) {
    if (job.kind !== "frame" || !["queued", "downloading", "extracting"].includes(job.status)) continue;
    job.status = "queued";
    job.progress = 0;
    job.updatedAt = new Date().toISOString();
    updateJob(job);
    if (job.sourceUrl) enqueue(job, job.sourceUrl);
    resumed += 1;
  }
  return resumed;
}
