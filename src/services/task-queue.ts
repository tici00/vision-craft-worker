let queue = Promise.resolve();

/** Serialize CPU-heavy FFmpeg work across visual extraction and clip rendering. */
export function enqueueWorkerTask<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.catch(() => undefined).then(task);
  queue = result.then(() => undefined, () => undefined);
  return result;
}
