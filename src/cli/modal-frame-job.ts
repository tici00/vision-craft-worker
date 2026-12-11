import fs from "node:fs/promises";
import path from "node:path";
import { downloadVideo } from "../services/download.js";
import { extractVideoFrames } from "../services/ffmpeg.js";

type Input = {
  videoUrl: string;
  intervalSeconds: number;
  maxFrames: number;
  maxResultBytes?: number;
};

async function main() {
  // Existing worker services log progress to stdout; keep the CLI's stdout
  // reserved for its single machine-readable JSON result.
  console.log = (...args: unknown[]) => console.error(...args);
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const input = JSON.parse(raw) as Input;
  if (!input.videoUrl || !Number.isInteger(input.intervalSeconds) ||
      input.intervalSeconds < 5 || input.intervalSeconds > 300 ||
      !Number.isInteger(input.maxFrames) || input.maxFrames < 1 || input.maxFrames > 12) {
    throw new Error("Parâmetros inválidos para extração serverless.");
  }

  const workDir = await fs.mkdtemp("/tmp/vision-craft-modal-");
  try {
    const source = await downloadVideo(input.videoUrl, workDir);
    const extracted = await extractVideoFrames(
      source,
      workDir,
      input.intervalSeconds,
      input.maxFrames,
    );
    if (!extracted.length) throw new Error("Nenhum frame foi extraído do vídeo.");

    let totalBytes = 0;
    const frames = await Promise.all(extracted.map(async (frame) => {
      const bytes = await fs.readFile(path.join(workDir, frame.fileName));
      totalBytes += bytes.byteLength;
      return {
        timestampSeconds: frame.timestampSeconds,
        mimeType: "image/jpeg" as const,
        data: bytes.toString("base64"),
      };
    }));
    const maxResultBytes = input.maxResultBytes ?? 6 * 1024 * 1024;
    if (totalBytes > maxResultBytes) {
      throw new Error("Resultado excede o limite de transporte configurado para o protótipo.");
    }
    process.stdout.write(JSON.stringify({ frames, totalBytes }));
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(error instanceof Error ? error.message : "Falha na extração serverless.");
  process.exitCode = 1;
});
