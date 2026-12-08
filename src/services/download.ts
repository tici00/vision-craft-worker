import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { v4 as uuid } from "uuid";

const DEFAULT_TIMEOUT_MS = Number(process.env.DOWNLOAD_TIMEOUT_MS || 15 * 60 * 1000);
const DEFAULT_MAX_MB = Number(process.env.MAX_REMOTE_VIDEO_MB || 4096);
const MAX_REDIRECTS = 5;
const DEFAULT_ALLOWED_SUFFIXES = ["supabase.co"];

function allowedHosts() {
  return (process.env.ALLOWED_DOWNLOAD_HOSTS || "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

function validateRemoteUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("A URL do vídeo é inválida."); }
  if (url.protocol !== "https:") throw new Error("A URL do vídeo precisa usar HTTPS.");
  if (url.username || url.password) throw new Error("A URL do vídeo não pode conter credenciais.");
  if (url.port && url.port !== "443") throw new Error("A URL do vídeo usa uma porta não permitida.");
  if (url.hostname.endsWith(".") || url.hostname.includes("%")) {
    throw new Error("O endereço do vídeo é inválido.");
  }

  const hostname = url.hostname.toLowerCase();
  const configured = allowedHosts();
  const isAllowed = configured.length
    ? configured.some((host) => hostname === host)
    : DEFAULT_ALLOWED_SUFFIXES.some((suffix) => hostname.endsWith(`.${suffix}`));
  if (!isAllowed) throw new Error("O host do vídeo não está na lista de origens permitidas.");
  return url;
}

async function fetchAllowedVideo(initialUrl: URL, signal: AbortSignal) {
  let current = initialUrl;
  for (let redirects = 0; ; redirects += 1) {
    // Validate every hop. Fetch's automatic redirect mode is deliberately disabled:
    // a trusted storage URL must never redirect the worker to an internal host.
    validateRemoteUrl(current.toString());
    const response = await fetch(current, { signal, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => {});
    if (!location || redirects >= MAX_REDIRECTS) {
      throw new Error("O download do vídeo excedeu o limite de redirecionamentos.");
    }
    current = validateRemoteUrl(new URL(location, current).toString());
  }
}

export async function downloadVideo(urlValue: string, destinationDir: string) {
  const url = validateRemoteUrl(urlValue);
  await fsPromises.mkdir(destinationDir, { recursive: true });
  const destination = path.join(destinationDir, `${uuid()}-source`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  const startedAt = Date.now();

  try {
    console.log(`[download] start host=${url.host}`);
    const response = await fetchAllowedVideo(url, controller.signal);
    if (!response.ok || !response.body) {
      throw new Error(`Falha ao baixar o vídeo (HTTP ${response.status}).`);
    }

    const maxBytes = DEFAULT_MAX_MB * 1024 * 1024;
    const contentLengthHeader = response.headers.get("content-length");
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body.cancel().catch(() => {});
      throw new Error(`O vídeo excede o limite remoto de ${DEFAULT_MAX_MB} MB.`);
    }

    let received = 0;
    let lastProgressLog = 0;
    const source = Readable.fromWeb(response.body as any);
    source.on("data", (chunk: Buffer) => {
      received += chunk.length;
      const now = Date.now();
      if (now - lastProgressLog >= 15000) {
        lastProgressLog = now;
        console.log(
          `[download] progress received=${Math.round(received / 1_000_000)}MB elapsed=${Math.round((now - startedAt) / 1000)}s${contentLength > 0 ? ` total=${Math.round(contentLength / 1_000_000)}MB` : ""}`,
        );
      }
      if (received > maxBytes) controller.abort();
    });
    await pipeline(source, fs.createWriteStream(destination));
    console.log(`[download] completed received=${Math.round(received / 1_000_000)}MB elapsed=${Math.round((Date.now() - startedAt) / 1000)}s`);
    return destination;
  } catch (error) {
    await fsPromises.unlink(destination).catch(() => {});
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("O download do vídeo excedeu o tempo limite ou o tamanho máximo.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
