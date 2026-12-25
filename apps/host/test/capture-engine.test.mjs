import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import dgram from 'node:dgram';
import { CaptureEngine } from '../dist/streaming/capture-engine.js';

function fakeChild() {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => true;
  return child;
}

function config() {
  return {
    ffmpegPath: 'ffmpeg',
    encoder: 'x264',
    capture: 'gdigrab',
    width: 1280,
    height: 720,
    fps: 60,
    bitrateKbps: 8000,
    audioDevice: null
  };
}

const sink = { video() {}, audio() {} };

test('an old start cannot clear the starting flag of a newer generation', async () => {
  const processes = [];
  const spawn = () => {
    const child = fakeChild();
    processes.push(child);
    return child;
  };
  const engine = new CaptureEngine(config(), () => {}, spawn);

  const firstStart = engine.start(sink);
  assert.equal(processes.length, 1, 'first start is waiting for its encoder probe');

  engine.stop();
  const secondStart = engine.start(sink);
  assert.equal(processes.length, 2, 'second generation began its own encoder probe');

  // Finish the stale generation while generation two is still probing.
  processes[0].emit('exit', 0);
  await firstStart;

  // This call must be ignored while generation two is still starting.
  await engine.start(sink);
  assert.equal(processes.length, 2, 'stale finally must not unlock another start');

  processes[1].emit('exit', 0);
  await secondStart;
  assert.equal(engine.active, true);
  engine.stop();
  assert.equal(engine.active, false);
});

test('a stale socket failure cannot tear down a newer generation', async () => {
  const processes = [];
  const spawn = () => {
    const child = fakeChild();
    processes.push(child);
    return child;
  };
  const sockets = [];
  const originalCreateSocket = dgram.createSocket;
  dgram.createSocket = () => {
    const socket = new EventEmitter();
    const index = sockets.length;
    socket.closed = false;
    socket.bind = (_port, _host, callback) => {
      if (index === 0) return; // Hold generation one's bind until after generation two starts.
      queueMicrotask(callback);
    };
    socket.address = () => ({ port: 31000 + index });
    socket.close = () => { socket.closed = true; };
    sockets.push(socket);
    return socket;
  };

  try {
    const engine = new CaptureEngine(config(), () => {}, spawn);
    const firstStart = engine.start(sink);
    processes[0].emit('exit', 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sockets.length, 1, 'the first generation is waiting for its UDP bind');

    engine.stop();
    const secondStart = engine.start(sink);
    processes[1].emit('exit', 0);
    await secondStart;
    assert.equal(engine.active, true);
    assert.equal(sockets.length, 2);

    sockets[0].emit('error', new Error('stale UDP bind failed'));
    await assert.rejects(firstStart, /stale UDP bind failed/);
    assert.equal(engine.active, true, 'a stale catch block must not stop the current stream');
    assert.equal(sockets[1].closed, false, 'the current generation socket must remain open');
    engine.stop();
  } finally {
    dgram.createSocket = originalCreateSocket;
  }
});

test('a late encoder probe cannot overwrite the newer generation encoder', async () => {
  const processes = [];
  const spawn = () => {
    const child = fakeChild();
    processes.push(child);
    return child;
  };
  const settings = config();
  settings.encoder = 'nvenc';
  const engine = new CaptureEngine(settings, () => {}, spawn);

  const firstStart = engine.start(sink);
  engine.stop();
  settings.encoder = 'x264';
  const secondStart = engine.start(sink);
  assert.equal(processes.length, 2);

  // Let the newer start finish first, then finish the obsolete hardware-encoder probe.
  processes[1].emit('exit', 0);
  await secondStart;
  assert.equal(engine.currentEncoder, 'x264');
  processes[0].emit('exit', 0);
  await firstStart;
  assert.equal(engine.currentEncoder, 'x264', 'stale probe results must not mutate the current encoder');
  assert.equal(engine.active, true);
  engine.stop();
});
