import { Router } from "express";
import multer from "multer";
import fs from "node:fs/promises";
import path from "node:path";
import { v4 as uuid } from "uuid";
import { requireWorkerToken } from "../services/auth.js";
import { extractAudio, extractVideoFrames, renderClip } from "../services/ffmpeg.js";
import { downloadVideo } from "../services/download.js";
import { createRenderJob, getRenderJob, retryFailedClips } from "../services/render-job.js";
import { createFrameJob, getFrameJob, readFrameJobFrames } from "../services/frame-job.js";
import { getOutputDir, getUploadDir, getJobTempDir } from "../services/storage-paths.js";

const router = Router();
const maxUploadMb = Number(process.env.MAX_UPLOAD_MB || 2048);

const storage = multer.diskStorage({
  destination: async (_req, _file, cb) => {
    const uploadDir = getUploadDir();
    await fs.mkdir(uploadDir, { recursive: true });
    cb(null, uploadDir);
  },
  filename: (_req, file, cb) => {
    cb(null, `${uuid()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_")}`);
  }
});

const upload = multer({ storage, limits: { fileSize: maxUploadMb * 1024 * 1024 } });

function publicJob(job: ReturnType<typeof getRenderJob>) {
  if (!job) return null;
  const { sourceUrl: _sourceUrl, publicBaseUrl: _publicBaseUrl, ...safe } = job;
  return safe;
}

router.post("/extract-audio", requireWorkerToken, upload.single("video"), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: "Envie o arquivo no campo multipart 'video'." });
  try {
    const outputDir = getOutputDir();
    await fs.mkdir(outputDir, { recursive: true });
    const id = uuid();
    const outputFile = path.join(outputDir, `${id}.mp3`);
    await extractAudio(req.file.path, outputFile);
    return res.json({ ok: true, audioId: id, audioUrl: `${req.protocol}://${req.get("host")}/media/${id}.mp3` });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : "Falha ao extrair áudio" });
  } finally {
    await fs.unlink(req.file.path).catch(() => {});
  }
});

router.post("/render-jobs", requireWorkerToken, async (req, res) => {
  try {
    const { videoUrl, clips } = req.body || {};
    const job = createRenderJob(videoUrl, clips, req.protocol, req.get("host") || "");
    return res.status(202).json({ ok: true, jobId: job.id, job: publicJob(job) });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : "Falha ao criar job de renderização" });
  }
});

router.get("/render-jobs/:id", requireWorkerToken, (req, res) => {
  const jobId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const job = getRenderJob(jobId);
  if (!job) return res.status(404).json({ ok: false, error: "Job não encontrado." });
  return res.json({ ok: true, job: publicJob(job) });
});

router.post("/render-jobs/:id/retry", requireWorkerToken, (req, res) => {
  try {
    const jobId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const refreshedSourceUrl =
      typeof req.body?.videoUrl === "string" ? req.body.videoUrl : undefined;
    const job = retryFailedClips(
      jobId,
      req.protocol,
      req.get("host") || "",
      refreshedSourceUrl,
    );
    return res.status(202).json({ ok: true, jobId: job.id, job: publicJob(job) });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : "Falha ao repetir os cortes" });
  }
});

router.post("/frame-jobs", requireWorkerToken, (req, res) => {
  try {
    const videoUrl = typeof req.body?.videoUrl === "string" ? req.body.videoUrl : "";
    const intervalSeconds = Number(req.body?.intervalSeconds ?? 30);
    const maxFrames = Number(req.body?.maxFrames ?? 12);
    const requestKey = typeof req.body?.requestKey === "string" ? req.body.requestKey : "";
    const job = createFrameJob(videoUrl, intervalSeconds, maxFrames, requestKey);
    return res.status(202).json({ ok: true, jobId: job.id, job: {
      id: job.id, status: job.status, progress: job.progress, error: job.error ?? null,
      frames: job.status === "completed" ? job.frames : [],
    }});
  } catch (error) {
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : "Falha ao criar tarefa visual." });
  }
});

router.get("/frame-jobs/:id", requireWorkerToken, (req, res) => {
  const jobId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const job = getFrameJob(jobId);
  if (!job) return res.status(404).json({ ok: false, error: "Tarefa visual não encontrada." });
  return res.json({ ok: true, job: {
    id: job.id, status: job.status, progress: job.progress, error: job.error ?? null,
    frames: job.status === "completed" ? job.frames : [],
  }});
});

router.get("/frame-jobs/:id/frames", requireWorkerToken, async (req, res) => {
  const jobId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const frames = await readFrameJobFrames(jobId);
    return res.json({ ok: true, frames });
  } catch (error) {
    const job = getFrameJob(jobId);
    if (!job) return res.status(404).json({ ok: false, error: "Tarefa visual não encontrada." });
    if (job.status !== "completed") return res.status(409).json({ ok: false, error: "Frames ainda não estão disponíveis." });
    return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : "Falha ao ler frames." });
  }
});

router.post("/extract-frames", requireWorkerToken, async (req, res) => {
  const videoUrl = typeof req.body?.videoUrl === "string" ? req.body.videoUrl : "";
  const intervalSeconds = Number(req.body?.intervalSeconds ?? 30);
  const maxFrames = Number(req.body?.maxFrames ?? 24);
  if (!videoUrl) return res.status(400).json({ ok: false, error: "Informe videoUrl." });

  const taskId = uuid();
  const jobDir = getJobTempDir(`frames-${taskId}`);
  try {
    const sourceFile = await downloadVideo(videoUrl, jobDir);
    const frames = await extractVideoFrames(sourceFile, jobDir, intervalSeconds, maxFrames);
    return res.json({
      ok: true,
      frames: await Promise.all(frames.map(async (frame) => ({
        timestampSeconds: frame.timestampSeconds,
        mimeType: "image/jpeg",
        data: (await fs.readFile(path.join(jobDir, frame.fileName))).toString("base64"),
      }))),
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : "Falha ao extrair frames do vídeo.",
    });
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
});

router.post("/render-clips", requireWorkerToken, upload.single("video"), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: "Envie o arquivo no campo multipart 'video'." });
  let clips: Array<{ start: number; end: number; name?: string }>;
  try {
    clips = JSON.parse(String(req.body.clips || "[]"));
    if (!Array.isArray(clips) || clips.length === 0) return res.status(400).json({ ok: false, error: "Informe pelo menos um corte em 'clips'. " });
  } catch {
    return res.status(400).json({ ok: false, error: "O campo 'clips' precisa conter JSON válido." });
  }
  try {
    const outputDir = getOutputDir();
    await fs.mkdir(outputDir, { recursive: true });
    const results = [];
    for (const [index, clip] of clips.entries()) {
      if (!(clip.end > clip.start) || clip.start < 0) throw new Error(`Corte inválido na posição ${index}.`);
      const id = uuid();
      const outputFile = path.join(outputDir, `${id}.mp4`);
      await renderClip(req.file.path, outputFile, clip.start, clip.end);
      results.push({ id, start: clip.start, end: clip.end, url: `${req.protocol}://${req.get("host")}/media/${id}.mp4` });
    }
    return res.json({ ok: true, clips: results });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : "Falha ao renderizar os cortes" });
  } finally {
    await fs.unlink(req.file.path).catch(() => {});
  }
});

export default router;
