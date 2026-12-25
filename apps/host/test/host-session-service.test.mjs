import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSessionService } from '../dist/webrtc/host-session-service.js';

function harness({ failCapture = false } = {}) {
  const sent = [];
  const closedSessions = [];
  const marked = [];
  const calls = [];
  let hooks = null;
  let adapterClosed = 0;
  let captureActive = false;
  const signaling = {
    sendSession: (type, sessionId, peerId, payload) => sent.push({ type, sessionId, peerId, payload }),
    markSession: (sessionId, state) => marked.push({ sessionId, state }),
    closeSession: sessionId => closedSessions.push(sessionId)
  };
  const adapter = {
    createOffer: async () => ({ type: 'offer', sdp: 'v=0\r\nforge-offer' }),
    createAnswer: async () => ({ type: 'answer', sdp: 'v=0\r\nforge-answer' }),
    setLocalDescription: async d => calls.push(['local', d.type]),
    setRemoteDescription: async d => calls.push(['remote', d.type]),
    addIceCandidate: async c => calls.push(['ice', c.candidate]),
    close: async () => { adapterClosed++; }
  };
  const published = { video: 0, audio: 0, closed: 0 };
  const publisher = {
    publishVideo: () => { published.video++; },
    publishAudio: () => { published.audio++; },
    close: () => { published.closed++; }
  };
  const capture = {
    get active() { return captureActive; },
    start: async sink => {
      if (failCapture) throw new Error('ffmpeg missing');
      captureActive = true;
      sink.video(Buffer.from([1]));
      sink.audio(Buffer.from([2]));
    },
    stop: () => { captureActive = false; }
  };
  const states = [];
  const service = new HostSessionService({
    signaling: () => signaling,
    createTransport: async h => { hooks = h; return { adapter, publisher }; },
    capture: () => capture,
    input: () => null,
    onStateChange: s => states.push(s)
  });
  return { service, sent, closedSessions, marked, calls, states, published, capture, get hooks() { return hooks; }, get adapterClosed() { return adapterClosed; } };
}

const answer = (sessionId = 's1', from = 'peer1') => ({ type: 'sdp.answer', sessionId, from, payload: { sdp: 'v=0\r\nanswer' } });
const candidate = (c, sessionId = 's1', from = 'peer1') => ({ type: 'ice.candidate', sessionId, from, payload: { candidate: { candidate: c, sdpMid: '0', sdpMLineIndex: 0 } } });

test('open sends an SDP offer to the paired peer', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  assert.equal(h.service.getState(), 'negotiating');
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].type, 'sdp.offer');
  assert.equal(h.sent[0].peerId, 'peer1');
  assert.equal(h.sent[0].payload.type, 'offer');
});

test('ICE candidates arriving before the answer are queued and applied after it', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  await h.service.signal(candidate('candidate:early'));
  assert.ok(!h.calls.some(c => c[0] === 'ice'));
  await h.service.signal(answer());
  assert.deepEqual(h.calls.filter(c => c[0] === 'ice'), [['ice', 'candidate:early']]);
  await h.service.signal(candidate('candidate:late'));
  assert.equal(h.calls.filter(c => c[0] === 'ice').length, 2);
});

test('signals for another session or peer are ignored', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  await h.service.signal(answer('other-session'));
  await h.service.signal(answer('s1', 'intruder'));
  assert.ok(!h.calls.some(c => c[0] === 'remote'));
});

test('capture starts only when the transport connects, and media flows to the publisher', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  assert.equal(h.capture.active, false);
  await h.service.signal(answer());
  h.hooks.onState('connected');
  await new Promise(r => setImmediate(r));
  assert.equal(h.service.getState(), 'connected');
  assert.equal(h.capture.active, true);
  assert.deepEqual(h.marked, [{ sessionId: 's1', state: 'connected' }]);
  assert.equal(h.published.video, 1);
  assert.equal(h.published.audio, 1);
});

test('a transport disconnect stops capture, closes the peer and tells the receiver', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  await h.service.signal(answer());
  h.hooks.onState('connected');
  await new Promise(r => setImmediate(r));
  h.hooks.onState('disconnected');
  await new Promise(r => setImmediate(r));
  assert.equal(h.capture.active, false);
  assert.equal(h.adapterClosed, 1);
  assert.equal(h.service.getState(), 'closed');
  assert.ok(h.sent.some(m => m.type === 'session.close'));
  assert.deepEqual(h.closedSessions, ['s1']);
  assert.equal(h.service.getActiveSessionId(), null);
});

test('a capture failure fails the session instead of leaving a silent link', async () => {
  const h = harness({ failCapture: true });
  await h.service.open('peer1', 's1');
  await h.service.signal(answer());
  h.hooks.onState('connected');
  await new Promise(r => setTimeout(r, 5));
  assert.equal(h.service.getState(), 'failed');
  assert.equal(h.service.getActiveSessionId(), null);
});

test('a new session replaces the old one and stale callbacks are ignored', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  const staleHooks = h.hooks;
  await h.service.open('peer1', 's2');
  assert.equal(h.service.getActiveSessionId(), 's2');
  assert.ok(h.closedSessions.includes('s1'));
  const before = h.sent.length;
  staleHooks.onIceCandidate({ candidate: 'candidate:stale', sdpMid: '0', sdpMLineIndex: 0 });
  assert.equal(h.sent.length, before);
});

test('an invalid answer fails the session', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  await h.service.signal({ type: 'sdp.answer', sessionId: 's1', from: 'peer1', payload: { sdp: 42 } });
  assert.equal(h.service.getState(), 'failed');
});

test('signaling closed state tears the session down; unrelated sessions do not', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  await h.service.sessionState('closed', 'peer1', 'unrelated');
  assert.equal(h.service.getActiveSessionId(), 's1');
  await h.service.sessionState('closed', 'peer1', 's1');
  assert.equal(h.service.getActiveSessionId(), null);
});

test('open without signaling is ignored safely', async () => {
  const service = new HostSessionService({ signaling: () => null, createTransport: async () => { throw new Error('unused'); }, capture: () => ({ active: false, start: async () => {}, stop() {} }), input: () => null });
  await service.open('peer1', 's1');
  assert.equal(service.getActiveSessionId(), null);
});

test('receiver telemetry is validated, rate-limited and exposed as measured metrics', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  await h.service.signal({ type: 'telemetry.report', sessionId: 's1', from: 'peer1', payload: { jitterMs: 18.25, packetsLost: 3, packetsReceived: 997 } });
  const first = h.service.getTelemetry();
  assert.equal(first.receiverJitterMs, 18.25);
  assert.equal(first.receiverPacketsLost, 3);
  assert.equal(first.receiverPacketsReceived, 997);
  assert.equal(first.receiverPacketLossPercent, 0.3);

  await h.service.signal({ type: 'telemetry.report', sessionId: 's1', from: 'peer1', payload: { jitterMs: 90000, packetsLost: 4, packetsReceived: 1000 } });
  assert.equal(h.service.getTelemetry().receiverJitterMs, 18.25, 'out-of-range jitter is rejected');
  await h.service.signal({ type: 'telemetry.report', sessionId: 's1', from: 'peer1', payload: { jitterMs: 5, packetsLost: -1, packetsReceived: 1000 } });
  assert.equal(h.service.getTelemetry().receiverPacketsLost, 3, 'negative counters are rejected');
});

test('receiver telemetry from a different peer or session is ignored', async () => {
  const h = harness();
  await h.service.open('peer1', 's1');
  await h.service.signal({ type: 'telemetry.report', sessionId: 'other', from: 'peer1', payload: { jitterMs: 3, packetsLost: 0, packetsReceived: 20 } });
  await h.service.signal({ type: 'telemetry.report', sessionId: 's1', from: 'intruder', payload: { jitterMs: 3, packetsLost: 0, packetsReceived: 20 } });
  assert.equal(h.service.getTelemetry().receiverJitterMs, null);
});

test('start and stop 10 times in a row leaves nothing running or leaked', async () => {
  const h = harness();
  for (let i = 1; i <= 10; i++) {
    const id = `cycle-${String(i).padStart(4, '0')}`;
    await h.service.open('peer1', id);
    assert.equal(h.service.getState(), 'negotiating', `cycle ${i} negotiating`);
    await h.service.signal(answer(id));
    h.hooks.onState('connected');
    await new Promise(r => setImmediate(r));
    assert.equal(h.service.getState(), 'connected', `cycle ${i} connected`);
    assert.equal(h.capture.active, true, `cycle ${i} capture running`);
    await h.service.close('stopped_on_pc');
    assert.equal(h.capture.active, false, `cycle ${i} capture stopped`);
    assert.equal(h.service.getActiveSessionId(), null, `cycle ${i} no active session`);
  }
  assert.equal(h.adapterClosed, 10, 'every peer connection was closed');
  assert.equal(h.published.closed, 10, 'every media bridge was closed');
  assert.equal(h.sent.filter(m => m.type === 'sdp.offer').length, 10);
  assert.equal(h.sent.filter(m => m.type === 'session.close' && m.payload.reason === 'stopped_on_pc').length, 10, 'the phone is told why each time');
});

test('a stream replaced by a new one closes the old one first', async () => {
  const h = harness();
  await h.service.open('peer1', 'first-0001');
  await h.service.open('peer1', 'second-001');
  assert.equal(h.service.getActiveSessionId(), 'second-001');
  assert.equal(h.adapterClosed, 1);
  assert.ok(h.sent.some(m => m.type === 'session.close' && m.sessionId === 'first-0001'));
});
