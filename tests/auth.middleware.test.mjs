import test from "node:test";
import assert from "node:assert/strict";
import { requireWorkerToken } from "../dist/services/auth.js";

function invokeMiddleware(token) {
  let statusCode = 200;
  let body;
  let nextCalled = false;
  const req = {
    header(name) {
      return name.toLowerCase() === "x-worker-token" ? token : undefined;
    },
  };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(value) {
      body = value;
      return this;
    },
  };
  requireWorkerToken(req, res, () => {
    nextCalled = true;
  });
  return { statusCode, body, nextCalled };
}

test("rejects requests when the worker token is not configured", () => {
  const previous = process.env.VIDEO_WORKER_TOKEN;
  delete process.env.VIDEO_WORKER_TOKEN;
  try {
    const result = invokeMiddleware("anything");
    assert.equal(result.statusCode, 500);
    assert.equal(result.nextCalled, false);
  } finally {
    if (previous === undefined) delete process.env.VIDEO_WORKER_TOKEN;
    else process.env.VIDEO_WORKER_TOKEN = previous;
  }
});

test("rejects a missing or incorrect worker token", () => {
  const previous = process.env.VIDEO_WORKER_TOKEN;
  process.env.VIDEO_WORKER_TOKEN = "expected-secret";
  try {
    for (const token of [undefined, "wrong-secret"]) {
      const result = invokeMiddleware(token);
      assert.equal(result.statusCode, 401);
      assert.equal(result.nextCalled, false);
    }
  } finally {
    if (previous === undefined) delete process.env.VIDEO_WORKER_TOKEN;
    else process.env.VIDEO_WORKER_TOKEN = previous;
  }
});

test("accepts the configured worker token", () => {
  const previous = process.env.VIDEO_WORKER_TOKEN;
  process.env.VIDEO_WORKER_TOKEN = "expected-secret";
  try {
    const result = invokeMiddleware("expected-secret");
    assert.equal(result.statusCode, 200);
    assert.equal(result.nextCalled, true);
    assert.equal(result.body, undefined);
  } finally {
    if (previous === undefined) delete process.env.VIDEO_WORKER_TOKEN;
    else process.env.VIDEO_WORKER_TOKEN = previous;
  }
});
