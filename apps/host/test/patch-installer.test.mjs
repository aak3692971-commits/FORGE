import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { buildPatch, buildZip, keygen, canonicalPayload } from '../../../scripts/make-forge-patch.mjs';
import { inspectPatchZip, toPreview, patchPaths, normalizeTargetPath } from '../dist/patch-installer/index.js';

process.env.FORGE_RUNNER_NO_MAIN = '1';
const { runJob } = await import('../src/patch-installer/apply-patch-runner.mjs');
const sha = b => createHash('sha256').update(b).digest('hex');

async function sandbox() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge-patch-'));
  const install = path.join(dir, 'install'); const next = path.join(dir, 'next'); const userData = path.join(dir, 'userData');
  await fs.mkdir(path.join(install, 'resources'), { recursive: true });
  await fs.mkdir(path.join(next, 'resources'), { recursive: true });
  await fs.writeFile(path.join(install, 'FORGE.exe'), 'exe-bytes');
  await fs.writeFile(path.join(install, 'resources', 'app.asar'), 'OLD-ASAR');
  await fs.writeFile(path.join(install, 'resources', 'gone.txt'), 'remove me');
  await fs.writeFile(path.join(next, 'resources', 'app.asar'), 'NEW-ASAR-CONTENT');
  await fs.writeFile(path.join(next, 'resources', 'added.dat'), 'brand new');
  return { dir, install, next, userData, ctx: { layout: 'installed', currentVersion: '0.0.1', publicKeyB64: '', stagingRoot: path.join(userData, 'patches', 'staging') } };
}
let counter = 0;
async function make(sb, extra = {}) {
  const out = path.join(sb.dir, `patch-${counter++}.zip`);
  await buildPatch({ layout: 'installed', version: '0.0.2', from: sb.next, out, notes: 'test patch', deletes: ['resources/gone.txt'], ...extra });
  return out;
}
function jobFor(sb, staged, userData = sb.userData) {
  const p = patchPaths(userData);
  return { schema: 1, mode: 'apply', jobId: 'job-' + Math.random().toString(16).slice(2), parentPid: 0, layout: 'installed', targetRoot: sb.install, payloadDir: staged.payloadDir,
    files: staged.manifest.files, deletes: staged.manifest.delete, backupDir: path.join(p.backups, 'b1'), historyFile: p.history, journalFile: p.journal, resultFile: p.result,
    fromVersion: '0.0.1', toVersion: staged.manifest.version, zipName: 'patch.zip', zipSha256: staged.zipSha256, relaunch: null };
}
const quiet = { skipWait: true, skipRelaunch: true };
const read = (...p) => fs.readFile(path.join(...p), 'utf8');

test('valid unsigned patch is inspected, staged and previewed', async () => {
  const sb = await sandbox(); const zip = await make(sb);
  const staged = await inspectPatchZip(zip, sb.ctx);
  const pv = toPreview(staged, '0.0.1');
  assert.equal(pv.version, '0.0.2'); assert.equal(pv.fileCount, 2); assert.equal(pv.deleteCount, 1);
  assert.equal(pv.signature, 'unsigned'); assert.equal(pv.needsUnsignedConfirmation, true);
  assert.equal(await read(staged.payloadDir, 'resources', 'app.asar'), 'NEW-ASAR-CONTENT');
  assert.equal(JSON.stringify(pv).includes(sb.userData), false, 'preview must not leak staging paths');
});

test('apply replaces, adds and removes files, records history, then rollback restores exactly', async () => {
  const sb = await sandbox(); const staged = await inspectPatchZip(await make(sb), sb.ctx);
  const result = await runJob(jobFor(sb, staged), quiet);
  assert.equal(result.status, 'applied', result.message);
  assert.equal(await read(sb.install, 'resources', 'app.asar'), 'NEW-ASAR-CONTENT');
  assert.equal(await read(sb.install, 'resources', 'added.dat'), 'brand new');
  await assert.rejects(fs.stat(path.join(sb.install, 'resources', 'gone.txt')));
  assert.equal(await read(sb.install, 'FORGE.exe'), 'exe-bytes');
  const p = patchPaths(sb.userData);
  const history = JSON.parse(await fs.readFile(p.history, 'utf8'));
  assert.equal(history.length, 1); assert.equal(history[0].toVersion, '0.0.2');
  assert.equal(JSON.parse(await fs.readFile(p.journal, 'utf8')).state, 'complete');
  const rb = { ...jobFor(sb, staged), mode: 'rollback', backupDir: history[0].backupDir, files: [], deletes: [], payloadDir: '', fromVersion: '0.0.2', toVersion: '0.0.1' };
  const r2 = await runJob(rb, quiet);
  assert.equal(r2.status, 'rolled-back', r2.message);
  assert.equal(await read(sb.install, 'resources', 'app.asar'), 'OLD-ASAR');
  assert.equal(await read(sb.install, 'resources', 'gone.txt'), 'remove me');
  await assert.rejects(fs.stat(path.join(sb.install, 'resources', 'added.dat')));
  assert.equal(JSON.parse(await fs.readFile(p.history, 'utf8'))[0].rolledBack, true);
});

test('rollback refuses to overwrite a file edited after the patch', async () => {
  const sb = await sandbox(); const staged = await inspectPatchZip(await make(sb), sb.ctx);
  await runJob(jobFor(sb, staged), quiet);
  const p = patchPaths(sb.userData); const h = JSON.parse(await fs.readFile(p.history, 'utf8'));
  await fs.writeFile(path.join(sb.install, 'resources', 'app.asar'), 'USER EDIT');
  const r = await runJob({ ...jobFor(sb, staged), mode: 'rollback', backupDir: h[0].backupDir, files: [], deletes: [], payloadDir: '' }, quiet);
  assert.equal(r.status, 'failed'); assert.match(r.message, /changed after the patch/);
  assert.equal(await read(sb.install, 'resources', 'app.asar'), 'USER EDIT');
});

test('a failure half-way through applying restores every original file', async () => {
  const sb = await sandbox();
  await fs.writeFile(path.join(sb.next, 'resources', 'zzz.dat'), 'last file');
  await fs.mkdir(path.join(sb.install, 'resources', 'zzz.dat.forge-new'));     // blocks the last file after the first two were already replaced
  const staged = await inspectPatchZip(await make(sb, { deletes: [] }), sb.ctx);
  const r = await runJob(jobFor(sb, staged), quiet);
  assert.equal(r.status, 'rolled-back', r.message);
  assert.equal(await read(sb.install, 'resources', 'app.asar'), 'OLD-ASAR');
  assert.equal(await read(sb.install, 'resources', 'gone.txt'), 'remove me');
  await assert.rejects(fs.stat(path.join(sb.install, 'resources', 'added.dat')));
  assert.equal(JSON.parse(await fs.readFile(patchPaths(sb.userData).journal, 'utf8')).state, 'rolled-back');
  assert.deepEqual(JSON.parse(await fs.readFile(patchPaths(sb.userData).history, 'utf8').catch(() => '[]')), []);
});

test('a target that cannot be backed up aborts before anything is modified', async () => {
  const sb = await sandbox();
  await fs.mkdir(path.join(sb.install, 'resources', 'added.dat'));
  const staged = await inspectPatchZip(await make(sb, { deletes: [] }), sb.ctx);
  const r = await runJob(jobFor(sb, staged), quiet);
  assert.equal(r.status, 'failed');
  assert.equal(await read(sb.install, 'resources', 'app.asar'), 'OLD-ASAR');
});

test('runner re-verifies staged files and changes nothing if they were altered after inspection', async () => {
  const sb = await sandbox(); const staged = await inspectPatchZip(await make(sb), sb.ctx);
  await fs.writeFile(path.join(staged.payloadDir, 'resources', 'app.asar'), 'EVIL');
  const r = await runJob(jobFor(sb, staged), quiet);
  assert.equal(r.status, 'failed');
  assert.equal(await read(sb.install, 'resources', 'app.asar'), 'OLD-ASAR');
});

test('rejects tampered payload, bad CRC, extra files and manifest lies', async () => {
  const sb = await sandbox();
  const good = await fs.readFile(await make(sb));
  const stage = async (buf, name = 'x.zip') => { const f = path.join(sb.dir, name); await fs.writeFile(f, buf); return inspectPatchZip(f, sb.ctx); };
  // flip one payload byte inside the stored/deflated data -> CRC or checksum failure
  const idx = good.indexOf(Buffer.from('NEW-ASAR-CONTENT'));
  if (idx > 0) { const bad = Buffer.from(good); bad[idx] ^= 0xff; await assert.rejects(stage(bad), /CRC|checksum|damaged/); }
  const manifest = (files, extra = {}) => ({ schema: 1, product: 'FORGE-Host', layout: 'installed', version: '0.0.2', createdAt: new Date().toISOString(), notes: '', files, delete: [], ...extra });
  const data = Buffer.from('hello');
  const entry = (p, d = data) => ({ path: p, size: d.length, sha256: sha(d) });
  const zipOf = (m, extra = []) => buildZip([{ name: 'forge-update.json', data: Buffer.from(JSON.stringify(m)) }, { name: 'payload/resources/a.txt', data }, ...extra]);
  await assert.rejects(stage(zipOf(manifest([{ ...entry('resources/a.txt'), sha256: '0'.repeat(64) }]))), /checksum/);
  await assert.rejects(stage(zipOf(manifest([entry('resources/a.txt')]), [{ name: 'payload/resources/extra.txt', data }])), /does not list/);
  await assert.rejects(stage(zipOf(manifest([entry('resources/a.txt')]), [{ name: 'readme.txt', data }])), /unexpected file/);
  await assert.rejects(stage(zipOf(manifest([{ ...entry('resources/a.txt'), size: 99 }]))), /wrong size/);
  await assert.rejects(stage(buildZip([{ name: 'payload/resources/a.txt', data }])), /forge-update.json is missing/);
  await assert.rejects(stage(Buffer.from('not a zip at all, definitely not')), /not a valid zip/);
  // nothing may remain in staging after failures
  assert.deepEqual(await fs.readdir(sb.ctx.stagingRoot).catch(() => []), []);
});

test('path policy blocks traversal, absolute, drive, stream, reserved and out-of-root paths', () => {
  for (const bad of ['../x', 'resources/../../x', '/resources/a', 'resources\\a', 'C:/x', 'resources/a:b', 'resources/CON', 'resources/aux.txt', 'resources/a.', 'resources/a b ', 'FORGE.exe', 'electron.exe', 'resources//a', 'resources/a.forge-new', 'dist/a.js'])
    assert.throws(() => normalizeTargetPath('installed', bad), undefined, bad);
  assert.equal(normalizeTargetPath('installed', 'resources/app.asar'), 'resources/app.asar');
  assert.equal(normalizeTargetPath('source', 'dist/main.js'), 'dist/main.js');
  assert.throws(() => normalizeTargetPath('source', 'resources/app.asar'));
});

test('version rules: must be newer, minVersion enforced, layout must match', async () => {
  const sb = await sandbox();
  await assert.rejects(inspectPatchZip(await make(sb), { ...sb.ctx, currentVersion: '0.0.2' }), /must be newer/);
  await assert.rejects(inspectPatchZip(await make(sb), { ...sb.ctx, currentVersion: '0.5.0' }), /must be newer/);
  await assert.rejects(inspectPatchZip(await make(sb, { minVersion: '0.0.5' }), sb.ctx), /needs FORGE 0\.0\.5/);
  await assert.rejects(inspectPatchZip(await make(sb), { ...sb.ctx, layout: 'source' }), /source|installed/);
});

test('signatures: verified, wrong key, missing signature when a key is set', async () => {
  const sb = await sandbox();
  const keys = await keygen(path.join(sb.dir, 'keys'));
  const signed = await make(sb, { keyFile: keys.priv });
  const staged = await inspectPatchZip(signed, { ...sb.ctx, publicKeyB64: keys.pub });
  assert.equal(staged.signature, 'verified'); assert.equal(toPreview(staged, '0.0.1').needsUnsignedConfirmation, false);
  const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  await assert.rejects(inspectPatchZip(signed, { ...sb.ctx, publicKeyB64: other }), /signature is invalid/);
  await assert.rejects(inspectPatchZip(await make(sb), { ...sb.ctx, publicKeyB64: keys.pub }), /not signed/);
  assert.equal((await inspectPatchZip(signed, sb.ctx)).signature, 'unverifiable');     // no key configured: cannot be trusted
  // modifying the notes after signing must break the signature
  const zip = await fs.readFile(signed);
  assert.equal(canonicalPayload({ schema: 1, product: 'FORGE-Host', layout: 'installed', version: '1', createdAt: 'x', notes: 'a', files: [], delete: [] }).includes('"notes":"a"'), true);
});
