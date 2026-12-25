import assert from 'node:assert/strict';
import test from 'node:test';
import { SendRateMeter, describeCandidatePair, isRtpFrameEnd } from '../dist/webrtc/transport-metrics.js';
import { NodeDataChannelTransport } from '../dist/webrtc/node-datachannel-transport.js';
import { HostSessionService } from '../dist/webrtc/host-session-service.js';

function rtp(length, marker) {
  const packet = Buffer.alloc(length);
  packet[0] = 0x80;
  packet[1] = (marker ? 0x80 : 0) | 96;
  return packet;
}

test('RTP frame-end detection requires a valid RTP v2 header with the marker bit', () => {
  assert.equal(isRtpFrameEnd(rtp(1200, true)), true);
  assert.equal(isRtpFrameEnd(rtp(1200, false)), false);
  assert.equal(isRtpFrameEnd(Buffer.from([0x80, 0xe0])), false);
  const wrongVersion = rtp(1200, true); wrongVersion[0] = 0x40;
  assert.equal(isRtpFrameEnd(wrongVersion), false);
});

test('send meter reports null before any data and during warm-up', () => {
  let now = 0;
  const meter = new SendRateMeter({ now: () => now });
  assert.deepEqual(meter.snapshot(), { videoBitrateKbps: null, audioBitrateKbps: null, videoFps: null });
  meter.recordVideo(rtp(1000, true));
  now = 400;
  assert.equal(meter.snapshot().videoBitrateKbps, null);
});

test('send meter computes bitrate and FPS from bytes and RTP marker bits', () => {
  let now = 0;
  const meter = new SendRateMeter({ now: () => now });
  // 2 seconds at 30 fps, 5 packets per frame of 1000 bytes (=> 1,200 kbps), plus 100 audio packets of 100 bytes.
  for (let frame = 0; frame < 60; frame++) {
    now = Math.round(frame * (1000 / 30));
    for (let p = 0; p < 5; p++) meter.recordVideo(rtp(1000, p === 4));
    if (frame % 2 === 0) meter.recordAudio(Buffer.alloc(100));
  }
  now = 2000;
  const snap = meter.snapshot();
  assert.equal(snap.videoBitrateKbps, 1200);
  assert.ok(snap.videoFps >= 29 && snap.videoFps <= 31, `fps ${snap.videoFps}`);
  assert.ok(snap.audioBitrateKbps > 0);
});

test('send meter drops to zero after the stream stops and keeps bounded memory', () => {
  let now = 0;
  const meter = new SendRateMeter({ now: () => now });
  for (let i = 0; i < 100_000; i++) { now = i / 20; meter.recordVideo(rtp(100, i % 5 === 4)); }
  assert.ok(meter.buckets.length <= 10);
  now += 5000;
  const snap = meter.snapshot();
  assert.equal(snap.videoBitrateKbps, 0);
  assert.equal(snap.videoFps, 0);
});

test('candidate pair description keeps only types, transport and path; never addresses', () => {
  const direct = describeCandidatePair({ local: { type: 'host', transportType: 'UDP', address: '192.168.1.5', port: 5000 }, remote: { type: 'srflx', address: '203.0.113.9', port: 6000 } });
  assert.deepEqual(direct, { localType: 'host', remoteType: 'srflx', transport: 'udp', path: 'direct' });
  assert.equal(JSON.stringify(direct).includes('192.168'), false);
  const relay = describeCandidatePair({ local: { type: 'relay', transportType: 'TLS' }, remote: { type: 'host' } });
  assert.equal(relay.path, 'relay');
  assert.equal(relay.transport, 'tls');
  assert.equal(describeCandidatePair(null), null);
  assert.equal(describeCandidatePair({ local: { type: 'bogus' }, remote: { type: 'host' } }), null);
  assert.equal(describeCandidatePair({ local: { type: 'host', transportType: 'weird' }, remote: { type: 'host' } }).transport, null);
});

function fakeNative(selectedPair) {
  const track = () => ({ sendMessageBinary: () => true, isOpen: () => true, close() {} });
  const channel = { getLabel: () => 'forge-input-v1', sendMessage: () => true, isOpen: () => true, close() {}, onOpen() {}, onClosed() {}, onMessage() {} };
  return {
    PeerConnection: class {
      close() {} setLocalDescription() {} setRemoteDescription() {} addRemoteCandidate() {}
      createDataChannel() { return channel; } addTrack() { return track(); }
      onLocalDescription() {} onLocalCandidate() {} onStateChange() {} onDataChannel() {}
      rtt() { return 12; }
      getSelectedCandidatePair() { if (selectedPair === 'throw') throw new Error('not connected'); return selectedPair; }
    },
    Video: class { addH264Codec() {} addSSRC() {} },
    Audio: class { addOpusCodec() { return ''; } addSSRC() {} }
  };
}

test('transport stats include sender rates and the selected candidate path', () => {
  const pair = { local: { type: 'host', transportType: 'UDP', address: '10.0.0.2' }, remote: { type: 'host' } };
  const transport = new NodeDataChannelTransport(fakeNative(pair), { iceServers: [] }, { onIceCandidate() {}, onState() {}, onInputChannel() {} });
  transport.publisher.publishVideo(rtp(1200, true));
  transport.publisher.publishAudio(Buffer.alloc(80));
  const stats = transport.stats();
  assert.equal(stats.videoSent, 1);
  assert.equal(stats.audioSent, 1);
  assert.equal(stats.rttMs, 12);
  assert.equal(stats.videoBitrateKbps, null); // still inside warm-up: not fabricated
  assert.deepEqual(stats.candidatePair, { localType: 'host', remoteType: 'host', transport: 'udp', path: 'direct' });
});

test('transport stats survive a native binding that throws or lacks candidate-pair support', () => {
  const throwing = new NodeDataChannelTransport(fakeNative('throw'), { iceServers: [] }, { onIceCandidate() {}, onState() {}, onInputChannel() {} });
  assert.equal(throwing.stats().candidatePair, null);
  const missing = fakeNative(null);
  delete missing.PeerConnection.prototype.getSelectedCandidatePair;
  const transport = new NodeDataChannelTransport(missing, { iceServers: [] }, { onIceCandidate() {}, onState() {}, onInputChannel() {} });
  assert.equal(transport.stats().candidatePair, null);
});

test('host session telemetry flattens new metrics and reports null when no session is active', () => {
  const service = new HostSessionService({ signaling: () => null, createTransport: async () => { throw new Error('unused'); }, capture: () => { throw new Error('unused'); }, input: () => null });
  const idle = service.getTelemetry();
  for (const key of ['videoBitrateKbps', 'audioBitrateKbps', 'videoFps', 'connectionPath', 'candidateLocalType', 'candidateRemoteType', 'candidateTransport', 'receiverJitterMs', 'receiverPacketsLost', 'receiverPacketsReceived', 'receiverPacketLossPercent']) assert.equal(idle[key], null, key);
});
