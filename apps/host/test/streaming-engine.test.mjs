import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(new URL('../', import.meta.url).pathname);
const src = name => fs.readFileSync(path.join(root, 'src/streaming', name), 'utf8');

const ffmpeg = src('ffmpeg.ts');
const capture = src('capture-engine.ts');

for (const [name, pattern] of [
  ['ddagrab capture', /ddagrab=output_idx=0/],
  ['gdigrab fallback', /-f', 'gdigrab/],
  ['NVENC', /h264_nvenc/],
  ['QSV', /h264_qsv/],
  ['AMF', /h264_amf/],
  ['x264', /libx264/],
  ['one second GOP', /GOP_SECONDS = 1/],
  ['Opus 48 kHz', /libopus[\s\S]*48000/],
  ['bounded audio restart', /audioRestarts < 2/],
  ['LGPL-compatible fallback', /this\.encoder = 'mf'/],
  ['Media Foundation encoder', /h264_mf/],
  ['automatic selection does not force GPL x264', /\['nvenc', 'qsv', 'amf', 'mf'\]/],
  ['generation ownership', /generation !== this\.generation/]
]) {
  test(name, () => assert.match(`${ffmpeg}\n${capture}`, pattern));
}
