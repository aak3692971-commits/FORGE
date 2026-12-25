#!/usr/bin/env node
// Adds the verified FFmpeg binary to the staged app. It is installed to <resources>/vendor/ffmpeg.exe,
// which is where the host looks for it (see src/streaming/ffmpeg-locate.ts).
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const stage = path.join(root, 'release-work', 'windows-app');
const files = [
  [path.join(root, 'vendor', 'ffmpeg.exe'), 'ffmpeg.exe'],
  [path.join(root, 'vendor', 'ffmpeg.sha256'), 'ffmpeg.sha256'],
  [path.join(root, 'apps', 'host', 'THIRD_PARTY_NOTICES.md'), 'THIRD_PARTY_NOTICES.md'],
];
await mkdir(path.join(stage, 'ffmpeg'), { recursive: true });
for (const [source, name] of files) await copyFile(source, path.join(stage, 'ffmpeg', name));

const file = path.join(stage, 'package.json');
const pkg = JSON.parse(await readFile(file, 'utf8'));
pkg.build.extraResources = [...(pkg.build.extraResources ?? []).filter(item => item.to !== 'vendor'),
  { from: 'ffmpeg', to: 'vendor' }];
await writeFile(file, JSON.stringify(pkg, null, 2) + '\n');
console.log('[OK] FFmpeg staged');
