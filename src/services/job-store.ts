import fs from "node:fs";
import path from "node:path";

export type JobRecord<T> = T & { id: string };

const jobs = new Map<string, JobRecord<unknown>>();
const dataDir = process.env.WORKER_DATA_DIR?.trim() || null;
const jobsDir = dataDir ? path.join(dataDir, "jobs") : null;

function persist(job: JobRecord<unknown>) {
  if (!jobsDir) return;
  fs.mkdirSync(jobsDir, { recursive: true });
  const target = path.join(jobsDir, `${job.id}.json`);
  const temporary = `${target}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(job), "utf8");
  fs.renameSync(temporary, target);
}

function loadPersistedJobs() {
  if (!jobsDir) return;
  try {
    fs.mkdirSync(jobsDir, { recursive: true });
    for (const name of fs.readdirSync(jobsDir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(jobsDir, name), "utf8")) as JobRecord<unknown>;
        if (parsed && typeof parsed.id === "string") jobs.set(parsed.id, parsed);
      } catch (error) {
        console.error(`[job-store] skipped invalid record ${name}: ${error instanceof Error ? error.message : "invalid JSON"}`);
      }
    }
    console.log(`[job-store] loaded ${jobs.size} persisted job(s)`);
  } catch (error) {
    console.error(`[job-store] persistence unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

loadPersistedJobs();

export function saveJob<T extends { id: string }>(job: T) {
  jobs.set(job.id, job);
  persist(job as JobRecord<unknown>);
  return job;
}

export function findJob<T extends { id: string }>(id: string) {
  return jobs.get(id) as T | undefined;
}

export function updateJob<T extends { id: string }>(job: T) {
  jobs.set(job.id, job);
  persist(job as JobRecord<unknown>);
  return job;
}

export function listJobs<T>() {
  return [...jobs.values()] as T[];
}

export function deleteJob(id: string) {
  jobs.delete(id);
  if (jobsDir) {
    try { fs.rmSync(path.join(jobsDir, `${id}.json`), { force: true }); }
    catch (error) { console.error(`[job-store] could not delete ${id}: ${error instanceof Error ? error.message : String(error)}`); }
  }
}

export function getPersistenceStatus() {
  return { enabled: Boolean(jobsDir), directory: dataDir };
}

export function getWorkerDataDir() {
  return dataDir;
}
