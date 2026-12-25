// FORGE patch runner. Runs OUTSIDE the app (spawned with ELECTRON_RUN_AS_NODE=1) after FORGE has quit, so that
// files FORGE had open can be replaced. Uses only Node built-ins. Never trusts the app's memory: it re-verifies every
// staged file hash, backs up every original, replaces atomically, verifies, and rolls back on any failure.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function sha256File(file) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}
async function exists(file) { try { await stat(file); return true; } catch { return false; } }
async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2));
  await rename(tmp, file);
}
/** Windows reports EBUSY/EPERM/EACCES while antivirus or a dying process still holds a file; retry for up to ~30 s. */
async function retry(fn, label) {
  let last;
  for (let i = 0; i < 60; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (!['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(e?.code)) break;
      await sleep(500);
    }
  }
  throw new Error(`${label}: ${last?.message ?? last}`);
}

function inside(root, rel) {
  const full = path.resolve(root, ...rel.split('/'));
  const r = path.resolve(root);
  if (full !== r && !full.toLowerCase().startsWith(r.toLowerCase() + path.sep)) throw new Error(`Path escapes the app folder: ${rel}`);
  return full;
}

async function waitForParentExit(pid) {
  if (!pid || pid === process.pid) return;
  const deadline = Date.now() + 90_000;
  for (;;) {
    try { process.kill(pid, 0); } catch (e) { if (e?.code === 'ESRCH') break; }
    if (Date.now() > deadline) throw new Error('FORGE did not close in time.');
    await sleep(300);
  }
  await sleep(1200); // child processes (GPU, renderer) release their handles just after the main process
}

export async function runJob(job, options = {}) {
  const log = [];
  const note = m => log.push(`${new Date().toISOString()} ${m}`);
  const setJournal = state => writeJsonAtomic(job.journalFile, { jobId: job.jobId, mode: job.mode, state, attempts: job.attempts ?? 0, backupDir: job.backupDir, jobFile: options.jobFile ?? '', updatedAt: new Date().toISOString() });
  const result = (status, message) => ({ jobId: job.jobId, mode: job.force ? 'recover' : job.mode, status, message, fromVersion: job.fromVersion, toVersion: job.toVersion, at: new Date().toISOString() });
  let outcome;
  try {
    if (!options.skipWait) await waitForParentExit(job.parentPid);
    outcome = job.mode === 'apply' ? await applyPatch(job, setJournal, note) : await rollbackPatch(job, setJournal, note);
  } catch (error) {
    note(`fatal: ${error?.message ?? error}`);
    outcome = result('failed', String(error?.message ?? error));
  }
  const r = outcome.status ? { ...result(outcome.status, outcome.message) } : outcome;
  try { await writeJsonAtomic(job.resultFile, r); } catch { /* best effort */ }
  try { await writeFile(path.join(path.dirname(job.resultFile), 'last-run.log'), log.join('\n')); } catch { /* best effort */ }
  if (!options.skipRelaunch && job.relaunch) {
    try {
      const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
      spawn(job.relaunch.command, job.relaunch.args, { cwd: job.relaunch.cwd, detached: true, stdio: 'ignore', windowsHide: false, env }).unref();
    } catch { /* the user can start FORGE manually */ }
  }
  return r;
}

async function applyPatch(job, setJournal, note) {
  // 1. Re-verify staged payload before touching the install.
  for (const f of job.files) {
    const staged = inside(job.payloadDir, f.path);
    if ((await sha256File(staged)) !== f.sha256) throw new Error(`Staged file changed after verification: ${f.path}`);
  }
  // 2. Back up every file we will change or remove.
  await setJournal('backing-up');
  const entries = [];
  for (const f of job.files) entries.push(await backupOne(job, f.path, f.sha256, note));
  for (const p of job.deletes) entries.push(await backupOne(job, p, null, note));
  await writeJsonAtomic(path.join(job.backupDir, 'backup.json'), { schema: 1, jobId: job.jobId, targetRoot: job.targetRoot, fromVersion: job.fromVersion, toVersion: job.toVersion, entries });
  // 3. Apply.
  await setJournal('applying');
  try {
    for (const f of job.files) {
      const dest = inside(job.targetRoot, f.path);
      await mkdir(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.forge-new`;
      await rm(tmp, { force: true });
      await copyFile(inside(job.payloadDir, f.path), tmp);
      if ((await sha256File(tmp)) !== f.sha256) throw new Error(`Copy verification failed: ${f.path}`);
      await retry(() => rename(tmp, dest), `Could not replace ${f.path}`);
      note(`wrote ${f.path}`);
    }
    for (const p of job.deletes) {
      const dest = inside(job.targetRoot, p);
      if (await exists(dest)) await retry(() => unlink(dest), `Could not remove ${p}`);
      note(`removed ${p}`);
    }
    await setJournal('verifying');
    for (const f of job.files) {
      if ((await sha256File(inside(job.targetRoot, f.path))) !== f.sha256) throw new Error(`Final verification failed: ${f.path}`);
    }
    for (const p of job.deletes) if (await exists(inside(job.targetRoot, p))) throw new Error(`Still present after removal: ${p}`);
  } catch (error) {
    note(`apply failed, rolling back: ${error.message}`);
    await setJournal('rolling-back');
    try {
      await restoreFromBackup(job, entries, note);
      await setJournal('rolled-back');
      return { status: 'rolled-back', message: `The update failed and FORGE was restored. Reason: ${error.message}` };
    } catch (rollbackError) {
      await setJournal('rolling-back');
      return { status: 'recovery-required', message: `The update failed and the automatic restore did not finish (${rollbackError.message}). Your original files are kept in ${job.backupDir}.` };
    }
  }
  // 4. Record.
  let history = [];
  try { history = JSON.parse(await readFile(job.historyFile, 'utf8')); } catch { /* first patch */ }
  history.push({ jobId: job.jobId, fromVersion: job.fromVersion, toVersion: job.toVersion, appliedAt: new Date().toISOString(), zipName: job.zipName, zipSha256: job.zipSha256, backupDir: job.backupDir, rolledBack: false });
  await writeJsonAtomic(job.historyFile, history);
  await setJournal('complete');
  await rm(path.dirname(job.payloadDir), { recursive: true, force: true }).catch(() => undefined);
  return { status: 'applied', message: `Updated to ${job.toVersion}.` };
}

async function backupOne(job, rel, newSha, note) {
  const target = inside(job.targetRoot, rel);
  if (!(await exists(target))) return { path: rel, existed: false, originalSha256: null, newSha256: newSha };
  const originalSha256 = await sha256File(target);
  const copy = inside(path.join(job.backupDir, 'files'), rel);
  await mkdir(path.dirname(copy), { recursive: true });
  await copyFile(target, copy);
  if ((await sha256File(copy)) !== originalSha256) throw new Error(`Backup verification failed: ${rel}`);
  note(`backed up ${rel}`);
  return { path: rel, existed: true, originalSha256, newSha256: newSha };
}

async function restoreFromBackup(job, entries, note) {
  for (const e of entries) {
    const target = inside(job.targetRoot, e.path);
    await rm(`${target}.forge-new`, { force: true }).catch(() => undefined);
    if (e.existed) {
      const copy = inside(path.join(job.backupDir, 'files'), e.path);
      if ((await sha256File(copy)) !== e.originalSha256) throw new Error(`Backup copy is damaged: ${e.path}`);
      await mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.forge-new`;
      await copyFile(copy, tmp);
      await retry(() => rename(tmp, target), `Could not restore ${e.path}`);
      if ((await sha256File(target)) !== e.originalSha256) throw new Error(`Restore verification failed: ${e.path}`);
    } else if (await exists(target)) {
      await retry(() => unlink(target), `Could not remove ${e.path}`);
    }
    note(`restored ${e.path}`);
  }
}

async function rollbackPatch(job, setJournal, note) {
  const backup = JSON.parse(await readFile(path.join(job.backupDir, 'backup.json'), 'utf8').catch(() => { throw new Error('The backup for this patch is missing.'); }));
  if (path.resolve(backup.targetRoot).toLowerCase() !== path.resolve(job.targetRoot).toLowerCase()) throw new Error('This backup belongs to a different FORGE folder.');
  if (!job.force) {
    // Refuse to undo over files that changed after the patch (a later manual edit or another patch).
    for (const e of backup.entries) {
      if (e.newSha256 === null) continue;
      const target = inside(job.targetRoot, e.path);
      if (!(await exists(target)) || (await sha256File(target)) !== e.newSha256) {
        return { status: 'failed', message: `${e.path} was changed after the patch, so it cannot be safely rolled back.` };
      }
    }
  }
  await setJournal('rolling-back');
  try { await restoreFromBackup(job, backup.entries, note); } catch (error) {
    return { status: 'recovery-required', message: `Rollback did not finish (${error.message}). Original files are kept in ${job.backupDir}.` };
  }
  try {
    const history = JSON.parse(await readFile(job.historyFile, 'utf8'));
    for (const h of history) if (h.backupDir === job.backupDir || h.jobId === backup.jobId) h.rolledBack = true;
    await writeJsonAtomic(job.historyFile, history);
  } catch { /* history is informational */ }
  await setJournal('rolled-back');
  return { status: 'rolled-back', message: `FORGE was restored to ${backup.fromVersion}.` };
}

// CLI entry: node apply-patch-runner.mjs <job.json>
const invoked = process.argv[1] ? path.basename(process.argv[1]) : '';
if (/runner\.mjs$/.test(invoked) && process.argv[2] && !process.env.FORGE_RUNNER_NO_MAIN) {
  const jobFile = path.resolve(process.argv[2]);
  const job = JSON.parse(await readFile(jobFile, 'utf8'));
  await runJob(job, { jobFile });
  process.exit(0);
}
