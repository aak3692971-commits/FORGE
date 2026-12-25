import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { locateFfmpeg, BUNDLED_FFMPEG_NAME } from '../dist/streaming/ffmpeg-locate.js';

const existsOnly = (...files) => async file => files.includes(file);
const resources = path.join('C:', 'FORGE', 'resources', 'vendor');
const repoVendor = path.join('C:', 'dev', 'forge', 'vendor');

test('a custom ffmpeg path chosen by the user is respected untouched', async () => {
  const result = await locateFfmpeg({ configuredPath: 'D:\\tools\\ffmpeg.exe', vendorDirs: [resources], platform: 'win32', exists: existsOnly(path.join(resources, BUNDLED_FFMPEG_NAME)) });
  assert.deepEqual(result, { path: 'D:\\tools\\ffmpeg.exe', source: 'configured' });
});

test('default setting prefers the bundled ffmpeg over PATH', async () => {
  const bundled = path.join(resources, BUNDLED_FFMPEG_NAME);
  const result = await locateFfmpeg({ configuredPath: 'ffmpeg.exe', vendorDirs: [resources], platform: 'win32', exists: existsOnly(bundled) });
  assert.deepEqual(result, { path: bundled, source: 'bundled' });
});

test('default setting is case-insensitive and searches vendor directories in priority order', async () => {
  const second = path.join(repoVendor, BUNDLED_FFMPEG_NAME);
  const result = await locateFfmpeg({ configuredPath: 'FFmpeg.EXE', vendorDirs: [resources, repoVendor], platform: 'win32', exists: existsOnly(second) });
  assert.deepEqual(result, { path: second, source: 'bundled' });
  const both = await locateFfmpeg({ configuredPath: 'ffmpeg.exe', vendorDirs: [resources, repoVendor], platform: 'win32', exists: existsOnly(second, path.join(resources, BUNDLED_FFMPEG_NAME)) });
  assert.equal(both.path, path.join(resources, BUNDLED_FFMPEG_NAME));
});

test('nothing bundled falls back to the bare command so Windows resolves it through PATH', async () => {
  const result = await locateFfmpeg({ configuredPath: 'ffmpeg.exe', vendorDirs: [resources, repoVendor], platform: 'win32', exists: existsOnly() });
  assert.deepEqual(result, { path: 'ffmpeg.exe', source: 'path' });
});

test('non-Windows hosts never pick the Windows binary', async () => {
  const result = await locateFfmpeg({ configuredPath: 'ffmpeg.exe', vendorDirs: [resources], platform: 'linux', exists: existsOnly(path.join(resources, BUNDLED_FFMPEG_NAME)) });
  assert.deepEqual(result, { path: 'ffmpeg.exe', source: 'path' });
});

test('the real file-system check treats a missing directory as "not bundled"', async () => {
  const result = await locateFfmpeg({ configuredPath: 'ffmpeg.exe', vendorDirs: ['/definitely/not/here'], platform: 'win32' });
  assert.equal(result.source, 'path');
});
