import fs from "node:fs/promises";
import path from "node:path";
import { v4 as uuid } from "uuid";
import { downloadVideo } from "./download.js";
import { extractVideoFrames } from "./ffmpeg.js";
import { deleteJob, findJob, listJobs, saveJob, updateJob } from "./job-store.js";
import { getWorkerDataDir } from "./job-store.js";

export type VisionFrameJob = {
  id: string;
  kind: "vision_frames";
  status: "queued" | "downloading" | "extracting" | "completed" | "failed";
  progress: number;
  intervalSeconds: number;
  maxFrames: number;
  frames: Array<{ fileName: string; timestampSeconds: number }>;
  sourceUrl: string;
  requestKey?: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
};

let queue = Promise.resolve();

function jobDirectory(id: string) {
  const root = getWorkerDataDir();
  if (!root) throw new Error("Jobs visuais recuperáveis exigem WORKER_DATA_DIR em armazenamento persistente.");
  return path.join(root, "vision-jobs", id);
}

function touch(job: VisionFrameJob) {
  job.updatedAt = new Date().toISOString();
  updateJob(job);
}

function enqueue(job: VisionFrameJob) {
  queue = queue.catch(() => {}).then(() => processJob(job));
}

export function getVisionFrameJob(id: string) {
  return findJob<VisionFrameJob>(id);
}

export function createVisionFrameJob(videoUrl: string, intervalSeconds: number, maxFrames: number, requestKey?: string) {
  if (!videoUrl) throw new Error("Informe videoUrl.");
  if (!getWorkerDataDir()) throw new Error("A análise visual assíncrona exige WORKER_DATA_DIR em disco persistente.");
  if (!Number.isFinite(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 3600) {
    throw new Error("O intervalo de amostragem deve ficar entre 5 e 3600 segundos.");
  }
  if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 48) {
    throw new Error("A quantidade de frames deve ficar entre 1 e 48.");
  }

  if (requestKey) {
    const existing = listJobs<VisionFrameJob>().find(
      (item) => item.kind === "vision_frames" && item.requestKey === requestKey,
    );
    if (existing) return existing;
  }

  const now = new Date().toISOString();
  const job: VisionFrameJob = {
    id: uuid(),
    kind: "vision_frames",
    status: "queued",
    progress: 0,
    intervalSeconds,
    maxFrames,
    frames: [],
    sourceUrl: videoUrl,
    ...(requestKey ? { requestKey } : {}),
    createdAt: now,
    updatedAt: now,
  };
  saveJob(job);
  enqueue(job);
  return job;
}

async function processJob(job: VisionFrameJob) {
  const directory = jobDirectory(job.id);
  const sourceFile = path.join(directory, "source-video");
  const framesDirectory = path.join(directory, "frames");
  try {
    await fs.mkdir(directory, { recursive: true });
    job.error = undefined;
    job.status = "downloading";
    job.progress = 5;
    touch(job);

    // Keep a completed download on durable storage. If extraction is interrupted,
    // a restart can reuse this source instead of fetching the original URL again.
    try {
      const stat = await fs.stat(sourceFile);
      if (!stat.isFile() || stat.size === 0) throw new Error("source ausente");
    } catch {
      await fs.rm(sourceFile, { force: true }).catch(() => {});
      const visionDownloadTimeoutMs = Number(process.env.VISION_DOWNLOAD_TIMEOUT_MS || 60 * 60 * 1000);
      const visionMaxRemoteVideoMb = Number(process.env.VISION_MAX_REMOTE_VIDEO_MB || 8192);
      const downloaded = await downloadVideo(job.sourceUrl, directory, {
        timeoutMs: Number.isFinite(visionDownloadTimeoutMs) && visionDownloadTimeoutMs > 0 ? visionDownloadTimeoutMs : 60 * 60 * 1000,
        maxMb: Number.isFinite(visionMaxRemoteVideoMb) && visionMaxRemoteVideoMb > 0 ? visionMaxRemoteVideoMb : 8192,
      });
      await fs.rename(downloaded, sourceFile);
    }

    job.status = "extracting";
    job.progress = 35;
    touch(job);
    await fs.rm(framesDirectory, { recursive: true, force: true });
    await fs.mkdir(framesDirectory, { recursive: true });
    const visionFfmpegTimeoutMs = Number(process.env.VISION_FFMPEG_TIMEOUT_MS || 60 * 60 * 1000);
    const frames = await extractVideoFrames(
      sourceFile,
      framesDirectory,
      job.intervalSeconds,
      job.maxFrames,
      Number.isFinite(visionFfmpegTimeoutMs) && visionFfmpegTimeoutMs > 0 ? visionFfmpegTimeoutMs : 60 * 60 * 1000,
    );
    if (frames.length === 0) throw new Error("Nenhum frame foi extraído do vídeo.");

    job.frames = frames;
    job.status = "completed";
    job.progress = 100;
    touch(job);
  } catch (error) {
    job.status = "failed";
    job.error = error instanceof Error ? error.message : "Falha ao extrair frames do vídeo.";
    touch(job);
    console.error(`[vision-job] failed id=${job.id} error=${job.error}`);
  }
}

export async function readVisionFrameJobFrames(id: string) {
  const job = getVisionFrameJob(id);
  if (!job || job.status !== "completed") throw new Error("Frames ainda não estão disponíveis.");
  const directory = path.join(jobDirectory(id), "frames");
  return Promise.all(job.frames.map(async (frame) => {
    const safeName = path.basename(frame.fileName);
    const data = (await fs.readFile(path.join(directory, safeName))).toString("base64");
    return { timestampSeconds: frame.timestampSeconds, mimeType: "image/jpeg", data };
  }));
}

/** Requeue unfinished visual jobs on startup; extraction reuses the durable source file. */
export function resumeInterruptedVisionFrameJobs() {
  const jobs = listJobs<VisionFrameJob>();
  let resumed = 0;
  for (const job of jobs) {
    if (job.kind !== "vision_frames" || !["queued", "downloading", "extracting"].includes(job.status)) continue;
    job.status = "queued";
    job.progress = 0;
    job.error = undefined;
    touch(job);
    enqueue(job);
    resumed += 1;
  }
  if (resumed) console.log(`[vision-job] resumed ${resumed} interrupted job(s)`);
  return resumed;
}

/**
 * Remove terminal visual jobs after a bounded retention period so persistent
 * disks do not grow forever. Active jobs are never removed by this cleanup.
 */
export async function cleanupExpiredVisionFrameJobs() {
  const configuredDays = Number(process.env.VISION_FRAME_JOB_RETENTION_DAYS || 7);
  const retentionDays = Number.isFinite(configuredDays) && configuredDays >= 1
    ? Math.min(configuredDays, 90)
    : 7;
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let removed = 0;

  for (const job of listJobs<VisionFrameJob>()) {
    if (job.kind !== "vision_frames" || !["completed", "failed"].includes(job.status)) continue;
    const updatedAt = Date.parse(job.updatedAt);
    if (!Number.isFinite(updatedAt) || updatedAt >= cutoff) continue;
    await fs.rm(jobDirectory(job.id), { recursive: true, force: true });
    deleteJob(job.id);
    removed += 1;
  }

  if (removed) console.log(`[vision-job] cleaned ${removed} expired job(s); retention=${retentionDays}d`);
  return removed;
}
