import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { StagedPatch } from './inspect.js';
import type { PatchLayout } from './manifest.js';

export interface PatchPaths { root: string; staging: string; jobs: string; backups: string; history: string; journal: string; result: string; }

export function patchPaths(userData: string): PatchPaths {
  const root = path.join(userData, 'patches');
  return { root, staging: path.join(root, 'staging'), jobs: path.join(root, 'jobs'), backups: path.join(root, 'backups'), history: path.join(root, 'history.json'), journal: path.join(root, 'journal.json'), result: path.join(root, 'last-result.json') };
}

export interface RunnerJob {
  schema: 1;
  mode: 'apply' | 'rollback';
  jobId: string;
  parentPid: number;
  layout: PatchLayout;
  /** installed: folder containing FORGE.exe. source: apps/host. */
  targetRoot: string;
  payloadDir: string;
  files: { path: string; size: number; sha256: string }[];
  deletes: string[];
  backupDir: string;
  historyFile: string;
  journalFile: string;
  resultFile: string;
  fromVersion: string;
  toVersion: string;
  zipName: string;
  zipSha256: string;
  /** rollback only: replay even if files do not match the patched hashes (crash recovery). */
  force?: boolean;
  attempts?: number;
  relaunch: { command: string; args: string[]; cwd: string } | null;
}

export interface HistoryEntry { jobId: string; fromVersion: string; toVersion: string; appliedAt: string; zipName: string; zipSha256: string; backupDir: string; rolledBack: boolean; }
export interface PatchResult { jobId: string; mode: 'apply' | 'rollback' | 'recover'; status: 'applied' | 'rolled-back' | 'failed' | 'recovery-required'; message: string; fromVersion: string; toVersion: string; at: string; }
export interface Journal { jobId: string; mode: string; state: string; attempts: number; backupDir: string; jobFile: string; updatedAt: string; }

async function readJson<T>(file: string): Promise<T | null> {
  try { return JSON.parse(await readFile(file, 'utf8')) as T; } catch { return null; }
}
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await rename(tmp, file);
}

export const readHistory = async (p: PatchPaths): Promise<HistoryEntry[]> => (await readJson<HistoryEntry[]>(p.history)) ?? [];
export const readJournal = (p: PatchPaths) => readJson<Journal>(p.journal);
export async function takeLastResult(p: PatchPaths): Promise<PatchResult | null> {
  const r = await readJson<PatchResult>(p.result);
  if (r) await rm(p.result, { force: true });
  return r;
}

/** The newest applied patch that has not been rolled back. Only this one may be rolled back. */
export async function rollbackCandidate(p: PatchPaths): Promise<HistoryEntry | null> {
  const list = await readHistory(p);
  for (let i = list.length - 1; i >= 0; i--) if (!list[i]!.rolledBack) return list[i]!;
  return null;
}

export interface LaunchEnv { userData: string; targetRoot: string; layout: PatchLayout; currentVersion: string; parentPid: number; relaunch: RunnerJob['relaunch']; runnerSource: string; execPath: string; }

/** Copies the runner out of the (about to be replaced) app into a temp-like folder under userData and spawns it detached. */
async function spawnRunner(env: LaunchEnv, job: RunnerJob): Promise<void> {
  const p = patchPaths(env.userData);
  await mkdir(p.jobs, { recursive: true });
  const jobFile = path.join(p.jobs, `${job.jobId}.json`);
  await writeJsonAtomic(jobFile, job);
  const runnerCopy = path.join(p.jobs, `${job.jobId}-runner.mjs`);
  await copyFile(env.runnerSource, runnerCopy);
  const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const child = spawn(env.execPath, [runnerCopy, jobFile], { detached: true, stdio: 'ignore', windowsHide: true, env: childEnv });
  child.unref();
}

export async function launchApply(env: LaunchEnv, staged: StagedPatch): Promise<string> {
  const p = patchPaths(env.userData);
  const jobId = randomUUID();
  const job: RunnerJob = {
    schema: 1, mode: 'apply', jobId, parentPid: env.parentPid, layout: env.layout, targetRoot: env.targetRoot,
    payloadDir: staged.payloadDir, files: staged.manifest.files, deletes: staged.manifest.delete,
    backupDir: path.join(p.backups, jobId), historyFile: p.history, journalFile: p.journal, resultFile: p.result,
    fromVersion: env.currentVersion, toVersion: staged.manifest.version, zipName: path.basename(staged.zipPath), zipSha256: staged.zipSha256, relaunch: env.relaunch
  };
  await spawnRunner(env, job);
  return jobId;
}

export async function launchRollback(env: LaunchEnv, entry: HistoryEntry, force = false): Promise<string> {
  const p = patchPaths(env.userData);
  const jobId = randomUUID();
  const job: RunnerJob = {
    schema: 1, mode: 'rollback', jobId, parentPid: env.parentPid, layout: env.layout, targetRoot: env.targetRoot,
    payloadDir: '', files: [], deletes: [], backupDir: entry.backupDir, historyFile: p.history, journalFile: p.journal, resultFile: p.result,
    fromVersion: entry.toVersion, toVersion: entry.fromVersion, zipName: entry.zipName, zipSha256: entry.zipSha256, force, relaunch: env.relaunch
  };
  await spawnRunner(env, job);
  return jobId;
}

/**
 * If a previous run died half-way (power cut, crash) the journal is left in a non-final state. Returns the journal so the
 * caller can restore the backup before anything else loads. Gives up after two attempts so it can never loop.
 */
export async function findInterruptedTransaction(p: PatchPaths): Promise<Journal | null> {
  const j = await readJournal(p);
  if (!j) return null;
  if (['complete', 'rolled-back', 'failed', 'backing-up'].includes(j.state)) return null;
  if (j.attempts >= 2) return null;
  return j;
}

/** Re-spawns the runner in forced rollback mode for a transaction that never finished. */
export async function launchRecovery(env: LaunchEnv, j: Journal): Promise<string> {
  const old = await readJson<RunnerJob>(j.jobFile);
  if (!old) throw new Error('The interrupted update has no job record.');
  const jobId = randomUUID();
  const p = patchPaths(env.userData);
  const job: RunnerJob = {
    ...old, mode: 'rollback', jobId, parentPid: env.parentPid, force: true, attempts: j.attempts + 1,
    payloadDir: '', files: [], deletes: [], backupDir: j.backupDir, historyFile: p.history, journalFile: p.journal, resultFile: p.result,
    fromVersion: old.toVersion, toVersion: old.fromVersion, relaunch: env.relaunch
  };
  await spawnRunner(env, job);
  return jobId;
}

export async function pruneOldStaging(p: PatchPaths): Promise<void> {
  const names = await readdir(p.staging).catch(() => [] as string[]);
  await Promise.all(names.map(n => rm(path.join(p.staging, n), { recursive: true, force: true }).catch(() => undefined)));
}

/** Keep the three newest backups; older ones are no longer rollback targets. */
export async function pruneOldBackups(p: PatchPaths, keep = 3): Promise<void> {
  const list = await readHistory(p);
  const keepIds = new Set(list.slice(-keep).map(h => h.backupDir));
  const names = await readdir(p.backups).catch(() => [] as string[]);
  for (const n of names) { const full = path.join(p.backups, n); if (!keepIds.has(full)) await rm(full, { recursive: true, force: true }).catch(() => undefined); }
}
