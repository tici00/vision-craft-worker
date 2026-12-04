import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

test("job records survive a worker process restart", () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "vision-craft-worker-"));
  const env = { ...process.env, WORKER_DATA_DIR: dataDir };

  const writeScript = `
    import { saveJob, updateJob } from "./dist/services/job-store.js";
    const job = { id: "persistence-test-job", status: "rendering", progress: 40, clips: [{ id: "clip-1", status: "completed" }] };
    saveJob(job);
    updateJob({ ...job, progress: 60, clips: [...job.clips, { id: "clip-2", status: "queued" }] });
  `;

  const readScript = `
    import assert from "node:assert/strict";
    import { findJob, listJobs, getPersistenceStatus } from "./dist/services/job-store.js";
    const job = findJob("persistence-test-job");
    assert.ok(job, "job should be loaded from disk on process startup");
    assert.equal(job.progress, 60);
    assert.equal(job.clips.length, 2);
    assert.equal(listJobs().length, 1);
    assert.equal(getPersistenceStatus().enabled, true);
  `;

  try {
    const write = spawnSync(process.execPath, ["--input-type=module", "-e", writeScript], {
      cwd: process.cwd(), env, encoding: "utf8",
    });
    assert.equal(write.status, 0, write.stderr || write.stdout);

    // A separate Node process simulates a fresh worker instance after restart.
    const read = spawnSync(process.execPath, ["--input-type=module", "-e", readScript], {
      cwd: process.cwd(), env, encoding: "utf8",
    });
    assert.equal(read.status, 0, read.stderr || read.stdout);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
