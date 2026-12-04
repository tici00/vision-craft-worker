import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { v4 as uuid } from "uuid";

const DEFAULT_TIMEOUT_MS = Number(process.env.DOWNLOAD_TIMEOUT_MS || 15 * 60 * 1000);
const DEFAULT_MAX_MB = Number(process.env.MAX_REMOTE_VIDEO_MB || 4096);
const MAX_REDIRECTS = 5;

function isPublicIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // shared address space
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function isPublicIp(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPublicIpv4(address);
  if (version !== 6) return false;
  const normalized = address.toLowerCase();
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice(7);
    if (isIP(mapped) === 4) return isPublicIpv4(mapped);
    return false;
  }
  // Only globally-routable IPv6 unicast (2000::/3) is accepted.
  const firstHextet = Number.parseInt(normalized.split(":")[0] || "0", 16);
  return Number.isFinite(firstHextet) && firstHextet >= 0x2000 && firstHextet <= 0x3fff;
}

function validateRemoteUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("A URL do vídeo é inválida."); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("A URL do vídeo precisa usar HTTP ou HTTPS.");
  if (url.username || url.password) throw new Error("URLs com credenciais embutidas não são permitidas.");
  return url;
}

/**
 * Resolve every hop immediately before connecting and reject private, loopback,
 * link-local, reserved, or otherwise non-public destinations. Redirects are
 * handled manually so a redirect cannot bypass destination validation.
 */
async function assertPublicDestination(url: URL): Promise<void> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("O destino do download não pode ser um host local.");
  }
  const version = isIP(hostname);
  const addresses = version
    ? [{ address: hostname }]
    : await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicIp(address))) {
    throw new Error("O destino do download precisa resolver exclusivamente para endereços IP públicos.");
  }
}

async function fetchPublicUrl(initialUrl: URL, signal: AbortSignal): Promise<Response> {
  let currentUrl = initialUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    await assertPublicDestination(currentUrl);
    const response = await fetch(currentUrl, { signal, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => {});
    if (!location) throw new Error("O servidor redirecionou o download sem informar o destino.");
    if (redirects === MAX_REDIRECTS) throw new Error("O download excedeu o limite de redirecionamentos.");
    currentUrl = validateRemoteUrl(new URL(location, currentUrl).toString());
  }
  throw new Error("Não foi possível resolver o redirecionamento do download.");
}

export async function downloadVideo(
  urlValue: string,
  destinationDir: string,
  options: { timeoutMs?: number; maxMb?: number } = {},
) {
  const url = validateRemoteUrl(urlValue);
  await fsPromises.mkdir(destinationDir, { recursive: true });
  const destination = path.join(destinationDir, `${uuid()}-source`);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxMb = options.maxMb ?? DEFAULT_MAX_MB;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    console.log(`[download] start host=${url.host}`);
    const response = await fetchPublicUrl(url, controller.signal);
    if (!response.ok || !response.body) throw new Error(`Falha ao baixar o vídeo (HTTP ${response.status}).`);

    const maxBytes = maxMb * 1024 * 1024;
    const contentLengthHeader = response.headers.get("content-length");
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body.cancel().catch(() => {});
      throw new Error(`O vídeo excede o limite remoto de ${maxMb} MB.`);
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
