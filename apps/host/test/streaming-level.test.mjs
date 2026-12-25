import test from 'node:test';
import assert from 'node:assert/strict';
import { h264Fmtp, h264LevelHex, H264_FMTP } from '../dist/streaming/ffmpeg.js';
import { WebRtcMediaBridge } from '../dist/webrtc/media-bridge.js';
import { CaptureEngine } from '../dist/streaming/capture-engine.js';
import { EventEmitter } from 'node:events';

const q = (width, height, fps, bitrateKbps) => ({ width, height, fps, bitrateKbps });

test('H.264 level follows picture size and frame rate (not stuck at 3.1)', () => {
  assert.equal(h264LevelHex(q(1280, 720, 30, 3500)), '1f');   // 3.1
  assert.equal(h264LevelHex(q(1280, 720, 60, 6000)), '28');   // 4.0
  assert.equal(h264LevelHex(q(1920, 1080, 30, 6000)), '28');  // 4.0
  assert.equal(h264LevelHex(q(1920, 1080, 60, 8000)), '2a');  // 4.2
  assert.equal(h264LevelHex(q(2560, 1440, 60, 14000)), '33'); // 5.1
  assert.equal(h264LevelHex(q(3840, 2160, 60, 25000)), '34'); // 5.2
});

test('SDP line keeps Constrained Baseline and level asymmetry', () => {
  assert.equal(h264Fmtp(q(1920, 1080, 60, 8000)), 'profile-level-id=42e02a;packetization-mode=1;level-asymmetry-allowed=1');
  assert.equal(h264Fmtp(undefined), H264_FMTP);
});

test('media bridge runs the failure handler once', () => {
  const bridge = new WebRtcMediaBridge();
  const seen = [];
  bridge.onFailed = reason => seen.push(reason);
  bridge.failed('encoder died');
  bridge.failed('again');
  assert.deepEqual(seen, ['encoder died']);
});

test('capture engine tells the sink when it gives up, after the retries run out', async () => {
  let spawned = 0;
  const fakeSpawn = () => {
    spawned++;
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    // Every ffmpeg start dies at once, except the encoder probe which must succeed.
    setImmediate(() => child.emit('exit', spawned <= 1 ? 0 : 1));
    return child;
  };
  const engine = new CaptureEngine({ width: 1280, height: 720, fps: 30, bitrateKbps: 3500, ffmpegPath: 'ffmpeg', capture: 'gdigrab', encoder: 'mf', audioDevice: null }, () => {}, fakeSpawn);
  const reasons = [];
  await engine.start({ video() {}, audio() {}, failed: reason => reasons.push(reason) });
  await new Promise(resolve => { const t = setInterval(() => { if (reasons.length) { clearInterval(t); resolve(); } }, 10); setTimeout(() => { clearInterval(t); resolve(); }, 3000); });
  assert.equal(reasons.length, 1);
  assert.equal(engine.active, false);
});
