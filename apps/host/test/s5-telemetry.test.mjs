import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeIceConfig, readIceConfig } from '../dist/networking/ice.js';
import { createGpuTelemetryReader, parseNvidiaSmi } from '../dist/performance/gpu-telemetry.js';
import { WebRtcPeerSession } from '../dist/webrtc/peer-session.js';
import { toNativeIceServers } from '../dist/webrtc/node-datachannel-transport.js';

test('ICE configuration accepts STUN and credentialed TURN, rejects invalid and unauthenticated TURN', () => {
  const config = normalizeIceConfig({
    iceServers: [
      { urls: 'stun:stun.example.net:3478' },
      { urls: 'turn:relay.example.net:3478?transport=udp', username: 'forge-user', credential: 'p@ss:word' },
      { urls: 'turn:relay.example.net:3478' },
      { urls: 'https://not-an-ice-server.example.net' },
      { urls: 'stun:bad host:3478' }
    ],
    iceTransportPolicy: 'relay'
  });
  assert.equal(config.iceServers.length, 2);
  assert.equal(config.iceTransportPolicy, 'relay');
});

test('ICE URL validation rejects malformed authority/path/fragment and relay-only without TURN', () => {
  for (const urls of ['stun://stun.example.net:3478', 'stun:stun.example.net/path', 'stun:stun.example.net#fragment', 'stun:bad..host:3478', 'stun:host:70000', 'stun:host?transport=udp', 'turns:relay.example.net:5349?transport=udp']) {
    assert.equal(normalizeIceConfig({ iceServers: [{ urls }] }).iceServers.length, 0, urls);
  }
  assert.deepEqual(normalizeIceConfig({ iceServers: [{ urls: 'stun:[2001:db8::1]:3478' }] }).iceServers.length, 1);
  assert.throws(() => normalizeIceConfig({ iceServers: [{ urls: 'stun:stun.example.net:3478' }], iceTransportPolicy: 'relay' }), /requires at least one valid TURN/);
  assert.throws(() => normalizeIceConfig({ iceServers: [], iceTransportPolicy: 'invalid' }), /must be "all" or "relay"/);
});

test('native ICE serialization percent-encodes TURN credentials without altering STUN URLs', () => {
  const config = normalizeIceConfig({
    iceServers: [
      { urls: 'stun:stun.example.net:3478' },
      { urls: 'turn:relay.example.net:3478?transport=udp', username: 'forge:user', credential: 'p@ss:word/one' }
    ]
  });
  assert.deepEqual(toNativeIceServers(config), [
    'stun:stun.example.net:3478',
    'turn:forge%3Auser:p%40ss%3Aword%2Fone@relay.example.net:3478?transport=udp'
  ]);
});

test('environment ICE parser supports relay-only policy without exposing defaults', () => {
  const config = readIceConfig({
    FORGE_ICE_SERVERS_JSON: JSON.stringify({ iceServers: [{ urls: 'turns:turn.example.net:5349', username: 'u', credential: 'c' }] }),
    FORGE_ICE_TRANSPORT_POLICY: 'relay'
  });
  assert.equal(config.iceTransportPolicy, 'relay');
  assert.equal(config.iceServers[0].username, 'u');
});

test('environment ICE parser fails clearly on malformed JSON and unusable TURN', () => {
  assert.throws(() => readIceConfig({ FORGE_ICE_SERVERS_JSON: '{bad json' }), /valid JSON/);
  assert.throws(() => readIceConfig({ FORGE_ICE_SERVERS_JSON: JSON.stringify({ iceServers: [{ urls: 'turn:relay.example.net:3478' }] }) }), /no usable/);
});

test('NVIDIA telemetry parser validates and averages multiple adapters without partial results', () => {
  assert.deepEqual(parseNvidiaSmi('20, 512\n60, 1024\n'), { gpuPercent: 40, gpuMemoryUsedMb: 1536 });
  assert.equal(parseNvidiaSmi('N/A, 128'), null);
  assert.equal(parseNvidiaSmi('101, 128'), null);
  assert.equal(parseNvidiaSmi('20, 512\nN/A, 128'), null);
  assert.equal(parseNvidiaSmi('20, 512\nbad row'), null);
});

test('GPU reader caches command results and shares in-flight reads', async () => {
  let calls = 0;
  let now = 10_000;
  const reader = createGpuTelemetryReader({
    platform: 'win32',
    cacheMs: 5000,
    now: () => now,
    runner: async () => { calls += 1; await Promise.resolve(); return { stdout: '35, 2048\n' }; }
  });
  const [a, b] = await Promise.all([reader(), reader()]);
  assert.deepEqual(a, b);
  assert.equal(a.gpuPercent, 35);
  assert.equal(calls, 1);
  now += 1000;
  await reader();
  assert.equal(calls, 1);
  now += 5000;
  await reader();
  assert.equal(calls, 2);
});

test('GPU reader reports Not reported on unsupported platforms without running commands', async () => {
  let calls = 0;
  const reader = createGpuTelemetryReader({ platform: 'linux', runner: async () => { calls += 1; return { stdout: '20, 10' }; } });
  assert.deepEqual(await reader(), { gpuPercent: null, gpuMemoryUsedMb: null, source: null, status: 'not-reported', vendorSupport: 'unknown' });
  assert.equal(calls, 0);
});

test('peer session exposes only finite non-negative transport metrics', async () => {
  const adapter = {
    async createOffer() { return { type: 'offer', sdp: 'v=0\\r\\n' }; },
    async createAnswer() { return { type: 'answer', sdp: 'v=0\\r\\n' }; },
    async setLocalDescription() {}, async setRemoteDescription() {}, async addIceCandidate() {}, async close() {},
    stats() { return { rttMs: 42.5, videoSent: 17, audioSent: 5 }; }
  };
  const peer = new WebRtcPeerSession(adapter);
  assert.deepEqual(peer.getTransportStats(), { rttMs: 42.5, videoSent: 17, audioSent: 5 });
  await peer.close();
});
