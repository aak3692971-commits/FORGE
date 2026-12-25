import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { buildPatch } from '../../../scripts/make-forge-patch.mjs';
import { inspectPatchZip, launchApply, launchRecovery, findInterruptedTransaction, patchPaths, readJournal, rollbackCandidate } from '../dist/patch-installer/index.js';

const here = path.dirname(new URL(import.meta.url).pathname);
const runnerSource = path.resolve(here, '..', 'src', 'patch-installer', 'apply-patch-runner.mjs');
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)); } };

test('real detached runner: waits for the app to exit, applies, relaunches; interrupted run is undone on next start', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge-e2e-'));
  const install = path.join(dir, 'install'); const next = path.join(dir, 'next'); const userData = path.join(dir, 'ud');
  await fs.mkdir(path.join(install, 'resources'), { recursive: true }); await fs.mkdir(path.join(next, 'resources'), { recursive: true });
  await fs.writeFile(path.join(install, 'resources', 'app.asar'), 'OLD'); await fs.writeFile(path.join(next, 'resources', 'app.asar'), 'NEW');
  const zip = path.join(dir, 'p.zip'); await buildPatch({ layout: 'installed', version: '0.0.2', from: next, out: zip });
  const paths = patchPaths(userData);
  const staged = await inspectPatchZip(zip, { layout: 'installed', currentVersion: '0.0.1', publicKeyB64: '', stagingRoot: paths.staging });

  // stand-in for FORGE: a process that is still running when the job is created
  const fakeApp = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 1500)'], { stdio: 'ignore' });
  const marker = path.join(dir, 'relaunched.txt');
  const env = { userData, targetRoot: install, layout: 'installed', currentVersion: '0.0.1', parentPid: fakeApp.pid, execPath: process.execPath, runnerSource,
    relaunch: { command: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'up')`], cwd: dir } };
  await launchApply(env, staged);
  await new Promise(r => setTimeout(r, 400));
  assert.equal(await fs.readFile(path.join(install, 'resources', 'app.asar'), 'utf8'), 'OLD', 'must not touch files while the app is still running');
  await until(() => fs.stat(marker).catch(() => null));                      // relaunch happened, so the runner finished
  assert.equal(await fs.readFile(path.join(install, 'resources', 'app.asar'), 'utf8'), 'NEW');
  const result = JSON.parse(await fs.readFile(paths.result, 'utf8'));
  assert.equal(result.status, 'applied');
  assert.equal((await rollbackCandidate(paths)).toVersion, '0.0.2');

  // simulate a power cut during a patch: journal says "applying" and the app file is half-way
  const journal = await readJournal(paths);
  await fs.writeFile(paths.journal, JSON.stringify({ ...journal, state: 'applying', attempts: 0 }));
  await fs.writeFile(path.join(install, 'resources', 'app.asar'), 'HALF-WRITTEN');
  const interrupted = await findInterruptedTransaction(paths);
  assert.ok(interrupted, 'interrupted transaction must be detected');
  await fs.rm(marker); await fs.rm(paths.result);
  await launchRecovery({ ...env, parentPid: 0 }, interrupted);
  await until(() => fs.stat(marker).catch(() => null));
  assert.equal(await fs.readFile(path.join(install, 'resources', 'app.asar'), 'utf8'), 'OLD', 'recovery restores the original');
  assert.equal(JSON.parse(await fs.readFile(paths.result, 'utf8')).mode, 'recover');
  assert.equal(await findInterruptedTransaction(paths), null, 'recovery finishes and does not repeat');
});
