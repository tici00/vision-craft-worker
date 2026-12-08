import test from "node:test";
import assert from "node:assert/strict";
import { enqueueWorkerTask } from "../dist/services/task-queue.js";

test("worker tasks execute sequentially even when an earlier task rejects", async () => {
  const events = [];
  const first = enqueueWorkerTask(async () => {
    events.push("first-start");
    await new Promise((resolve) => setTimeout(resolve, 20));
    events.push("first-end");
    throw new Error("expected failure");
  });
  const second = enqueueWorkerTask(async () => {
    events.push("second-start");
    events.push("second-end");
    return "ok";
  });

  await assert.rejects(first, /expected failure/);
  assert.equal(await second, "ok");
  assert.deepEqual(events, ["first-start", "first-end", "second-start", "second-end"]);
});
