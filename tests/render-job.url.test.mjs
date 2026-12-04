import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRefreshedSourceUrl } from "../dist/services/render-job.js";

test("accepts HTTPS signed source URLs and preserves their query string", () => {
  const value = "https://storage.example.com/video.mp4?token=abc%2F123&expires=123";
  assert.equal(normalizeRefreshedSourceUrl(value), value);
});

test("normalizes valid HTTPS URLs", () => {
  assert.equal(
    normalizeRefreshedSourceUrl("https://storage.example.com/video.mp4"),
    "https://storage.example.com/video.mp4",
  );
});

test("rejects HTTP source URLs", () => {
  assert.throws(
    () => normalizeRefreshedSourceUrl("http://storage.example.com/video.mp4"),
    /precisa usar HTTPS/,
  );
});

test("rejects malformed source URLs", () => {
  assert.throws(
    () => normalizeRefreshedSourceUrl("not-a-url"),
    /URL atualizada do vídeo é inválida/,
  );
});
