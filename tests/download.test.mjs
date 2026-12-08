import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { downloadVideo } from "../dist/services/download.js";

test("rejects non-HTTPS and untrusted hosts before making a request", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response("unexpected"); };
  try {
    await assert.rejects(
      downloadVideo("http://project.supabase.co/video", os.tmpdir()),
      /HTTPS/,
    );
    await assert.rejects(
      downloadVideo("https://127.0.0.1/video", os.tmpdir()),
      /lista de origens permitidas/,
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("validates redirect destinations before following them", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(null, {
      status: 302,
      headers: { location: "http://169.254.169.254/latest/meta-data/" },
    });
  };
  try {
    await assert.rejects(
      downloadVideo("https://project.supabase.co/storage/signed/video", os.tmpdir()),
      /HTTPS/,
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("downloads from an allowed HTTPS storage host", async () => {
  const originalFetch = globalThis.fetch;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "vision-download-test-"));
  globalThis.fetch = async () => new Response(Buffer.from("video-bytes"), {
    status: 200,
    headers: { "content-length": "11" },
  });
  try {
    const file = await downloadVideo(
      "https://project.supabase.co/storage/signed/video",
      directory,
    );
    assert.equal(await fs.readFile(file, "utf8"), "video-bytes");
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(directory, { recursive: true, force: true });
  }
});
