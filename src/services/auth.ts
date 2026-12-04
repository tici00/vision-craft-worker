import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export function requireWorkerToken(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.VIDEO_WORKER_TOKEN;
  const received = req.header("x-worker-token");

  if (!expected) {
    return res.status(500).json({
      ok: false,
      error: "VIDEO_WORKER_TOKEN não está configurado."
    });
  }

  const expectedBytes = Buffer.from(expected, "utf8");
  const receivedBytes = Buffer.from(received ?? "", "utf8");
  const valid =
    receivedBytes.length === expectedBytes.length &&
    timingSafeEqual(receivedBytes, expectedBytes);

  if (!valid) {
    return res.status(401).json({
      ok: false,
      error: "Token do worker inválido."
    });
  }

  next();
}
