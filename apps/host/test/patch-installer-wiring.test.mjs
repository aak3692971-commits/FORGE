import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.resolve(here, '..', '..', '..');
const read = (...p) => readFile(path.join(host, ...p), 'utf8');

test('desktop: every patch IPC channel checks the sender and is exposed on the preload bridge', async () => {
  const main = await read('apps/host/src/main.ts'); const preload = await read('apps/host/src/preload.cts');
  for (const channel of ['patch:status', 'patch:choose', 'patch:apply', 'patch:rollback', 'patch:last-result']) {
    const at = main.indexOf(`ipcMain.handle('${channel}'`); assert.ok(at > 0, channel);
    assert.match(main.slice(at, at + 200), /isTrustedSender/, channel);
    assert.ok(preload.includes(`'${channel}'`), `${channel} missing from preload`);
  }
  assert.doesNotMatch(await read('apps/host/src/ui/app.js'), /Updater is not connected/);
});

test('desktop: the apply handler refuses unsigned patches unless the user confirmed, and only uses a staged id', async () => {
  const main = await read('apps/host/src/main.ts');
  const at = main.indexOf("ipcMain.handle('patch:apply'"); const body = main.slice(at, at + 1600);
  assert.match(body, /stagedPatches\.get\(id\)/); assert.match(body, /signature !== 'verified' && acceptUnsigned !== true/);
});

test('desktop: the runner ships in dist and the build no longer copies scripts that do not exist', async () => {
  const copy = await read('apps/host/scripts/copy-static.mjs');
  assert.match(copy, /apply-patch-runner\.mjs/); assert.doesNotMatch(copy, /apply-local-update|apply-update/);
});

test('crash recovery runs before the app starts normally', async () => {
  const main = await read('apps/host/src/main.ts');
  assert.ok(main.indexOf('findInterruptedTransaction') > 0 && main.indexOf('findInterruptedTransaction') < main.indexOf('registerCoverProtocol();'));
});

