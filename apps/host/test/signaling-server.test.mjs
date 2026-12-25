import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { createEnvelope } from '../../../packages/shared/dist/index.js';
import { loadOrCreateIdentity, authBytes, sessionSignatureBytes, verifySignature } from '../dist/networking/security.js';
import { generateSelfSignedCert, loadOrCreateTlsMaterial } from '../dist/networking/self-signed-cert.js';
import { SignalingHub, startSignalingServer } from '../dist/networking/signaling-server.js';
import { SignalingClient } from '../dist/networking/signaling-client.js';

const tmp = prefix => mkdtemp(path.join(os.tmpdir(), prefix));
const env = (type, seq, payload) => JSON.stringify(createEnvelope(type, 'control_0001', seq, payload));
let ws; try { ws = (await import('ws')).default; } catch { ws = null; }

function fakeSocket() { const s = { sent: [], closed: null, send(d) { s.sent.push(JSON.parse(d)); }, close(c, r) { s.closed = { c, r }; } }; return s; }
const last = (s, type) => [...s.sent].reverse().find(m => m.type === type);

async function authOn(hub, socket, identity, role, name = 'Device') {
  const conn = hub.connect(socket, 'test-ip');
  const nonce = socket.sent[0].payload.nonce;
  conn.receive(env('auth', 0, { role, deviceId: identity.deviceId, publicKey: identity.publicKey, name, signature: identity.sign(authBytes(role, identity.deviceId, nonce, 1)) }));
  return conn;
}

test('self-signed certificate is a valid, self-verifying X.509 with the expected names', () => {
  const m = generateSelfSignedCert({ hosts: ['192.168.1.20', 'forge.local'] });
  const c = new X509Certificate(m.cert);
  assert.equal(c.verify(c.publicKey), true);
  assert.equal(c.ca, false);
  assert.match(c.subjectAltName, /DNS:localhost/); assert.match(c.subjectAltName, /IP Address:127\.0\.0\.1/);
  assert.match(c.subjectAltName, /IP Address:192\.168\.1\.20/); assert.match(c.subjectAltName, /DNS:forge\.local/);
  assert.match(m.fingerprint256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.ok(new Date(c.validTo) > new Date(Date.now() + 700 * 86400000));
  assert.match(c.keyUsage?.join(',') ?? '', /1\.3\.6\.1\.5\.5\.7\.3\.1/);
});

test('TLS material persists and is not silently replaced', async () => {
  const d = await tmp('forge-tls-'); const a = await loadOrCreateTlsMaterial(d); const b = await loadOrCreateTlsMaterial(d);
  assert.equal(a.fingerprint256, b.fingerprint256);
});

test('hub: only auth is allowed first, and a device may only claim the ID derived from its key', async () => {
  const hub = new SignalingHub({ authTimeoutMs: 60000 });
  const s1 = fakeSocket(); const c1 = hub.connect(s1, 'ip'); c1.receive(env('pair.open', 0, {}));
  assert.equal(s1.closed?.c, 1008); assert.equal(last(s1, 'error').payload.code, 'auth_required');
  const a = await loadOrCreateIdentity(await tmp('forge-a-')); const b = await loadOrCreateIdentity(await tmp('forge-b-'));
  const s2 = fakeSocket(); const c2 = hub.connect(s2, 'ip'); const nonce = s2.sent[0].payload.nonce;
  c2.receive(env('auth', 0, { role: 'receiver', deviceId: a.deviceId, publicKey: b.publicKey, name: 'x', signature: b.sign(authBytes('receiver', a.deviceId, nonce, 1)) }));
  assert.equal(s2.closed?.c, 1008); assert.equal(c2.deviceId, null);
  const s3 = fakeSocket(); const c3 = hub.connect(s3, 'ip'); const n3 = s3.sent[0].payload.nonce;
  c3.receive(env('auth', 0, { role: 'host', deviceId: a.deviceId, publicKey: a.publicKey, signature: a.sign(authBytes('host', a.deviceId, 'wrong-nonce', 1)) }));
  assert.equal(s3.closed?.c, 1008); assert.ok(n3);
});

test('receiver auth.ok returns the requested authenticated host identity over the pinned channel', async () => {
  const hub = new SignalingHub({ authTimeoutMs: 60000 });
  const host = await loadOrCreateIdentity(await tmp('forge-host-'));
  const phone = await loadOrCreateIdentity(await tmp('forge-phone-'));
  const hostSocket = fakeSocket();
  await authOn(hub, hostSocket, host, 'host', 'My PC');

  const phoneSocket = fakeSocket();
  const phoneConnection = hub.connect(phoneSocket, 'phone-ip');
  const nonce = phoneSocket.sent[0].payload.nonce;
  phoneConnection.receive(env('auth', 0, {
    role: 'receiver', deviceId: phone.deviceId, publicKey: phone.publicKey,
    name: 'Android receiver', targetHostId: host.deviceId,
    signature: phone.sign(authBytes('receiver', phone.deviceId, nonce, 1))
  }));
  const reply = last(phoneSocket, 'auth.ok').payload;
  assert.equal(reply.deviceId, phone.deviceId);
  assert.deepEqual(reply.host, { deviceId: host.deviceId, publicKey: host.publicKey, name: 'My PC', paired: false });
  hub.core.allowReceiver(host.deviceId, phone.deviceId);
  const reconnectSocket = fakeSocket();
  const reconnect = hub.connect(reconnectSocket, 'phone-ip');
  const reconnectNonce = reconnectSocket.sent[0].payload.nonce;
  reconnect.receive(env('auth', 0, {
    role: 'receiver', deviceId: phone.deviceId, publicKey: phone.publicKey,
    name: 'Android receiver', targetHostId: host.deviceId,
    signature: phone.sign(authBytes('receiver', phone.deviceId, reconnectNonce, 1))
  }));
  assert.equal(last(reconnectSocket, 'auth.ok').payload.host.paired, true);

  const unknownSocket = fakeSocket();
  const unknownConnection = hub.connect(unknownSocket, 'other-phone');
  const unknownNonce = unknownSocket.sent[0].payload.nonce;
  unknownConnection.receive(env('auth', 0, {
    role: 'receiver', deviceId: phone.deviceId, publicKey: phone.publicKey,
    targetHostId: 'f'.repeat(32),
    signature: phone.sign(authBytes('receiver', phone.deviceId, unknownNonce, 1))
  }));
  assert.equal(unknownSocket.closed?.r, 'host_unavailable');
});

test('hub: role checks, replacement of duplicate connections and rate limiting', async () => {
  const hub = new SignalingHub({ authTimeoutMs: 60000, maxMessagesPerWindow: 5 });
  const host = await loadOrCreateIdentity(await tmp('forge-h-')); const phone = await loadOrCreateIdentity(await tmp('forge-p-'));
  const hs = fakeSocket(); const hc = await authOn(hub, hs, host, 'host');
  const ps = fakeSocket(); const pc = await authOn(hub, ps, phone, 'receiver', 'Phone');
  assert.equal(last(hs, 'auth.ok') !== undefined && last(ps, 'auth.ok') !== undefined, true);
  pc.receive(env('pair.open', 1, {}));
  assert.equal(last(ps, 'error').payload.code, 'forbidden');
  hc.receive(env('pair.request', 1, { pin: '123456' }));
  assert.equal(last(hs, 'error').payload.code, 'forbidden');
  const hs2 = fakeSocket(); await authOn(hub, hs2, host, 'host');
  assert.equal(hs.closed?.c, 4000);
  for (let i = 0; i < 6; i += 1) pc.receive(env('pair.request', 2 + i, { pin: '000000' }));
  assert.equal(ps.closed?.r, 'rate_limited');
});

test('hub: only a paired phone can open a session, and a revoked phone is refused', async () => {
  const hub = new SignalingHub({ authTimeoutMs: 60000 });
  const host = await loadOrCreateIdentity(await tmp('forge-h-')); const phone = await loadOrCreateIdentity(await tmp('forge-p-'));
  const hs = fakeSocket(); const hc = await authOn(hub, hs, host, 'host');
  const ps = fakeSocket(); const pc = await authOn(hub, ps, phone, 'receiver', 'Phone');
  const open = (seq, sid) => { const data = { requestedAt: 1 }; pc.receive(env('session.open', seq, { sessionId: sid, to: host.deviceId, sequence: seq, signature: phone.sign(sessionSignatureBytes({ type: 'session.open', from: phone.deviceId, to: host.deviceId, sessionId: sid, sequence: seq, payload: data, protocolVersion: 1 })), data })); };
  open(1, 'sess_unpaired1');
  assert.equal(last(ps, 'error').payload.code, 'session_rejected');
  hc.receive(env('pair.open', 1, {})); const pin = last(hs, 'pair.opened').payload.pin; assert.match(pin, /^\d{6}$/);
  pc.receive(env('pair.request', 1, { pin }));
  assert.equal(last(hs, 'pair.request').payload.deviceId, phone.deviceId);
  hc.receive(env('pair.accept', 2, { deviceId: phone.deviceId }));
  assert.ok(last(ps, 'pair.accept'));
  open(2, 'sess_paired0001');
  const forwarded = last(hs, 'session.open').payload;
  assert.equal(forwarded.from, phone.deviceId); assert.ok(last(ps, 'session.accepted'));
  assert.equal(verifySignature(phone.publicKey, sessionSignatureBytes({ type: 'session.open', from: phone.deviceId, to: host.deviceId, sessionId: 'sess_paired0001', sequence: 2, payload: forwarded.data, protocolVersion: 1 }), forwarded.signature), true);
  open(2, 'sess_paired0001');
  assert.equal(last(ps, 'error').payload.code, 'session_rejected');
  hub.revoke(host.deviceId, phone.deviceId);
  assert.equal(last(ps, 'error').payload.code, 'revoked');
  open(3, 'sess_paired0002');
  assert.equal(last(ps, 'error').payload.code, 'session_rejected');
});

test('wss end to end: real host client pairs with a phone, then signals a session', { skip: ws ? false : 'ws package not installed' }, async (t) => {
  const tls = generateSelfSignedCert();
  const server = await startSignalingServer({ port: 0, host: '127.0.0.1', tls });
  t.after(() => server.close());
  const url = `wss://127.0.0.1:${server.port}`;
  const hostIdentity = await loadOrCreateIdentity(await tmp('forge-host-')); const phone = await loadOrCreateIdentity(await tmp('forge-phone-'));
  const events = { pin: null, signals: [], opened: [] };
  const client = new SignalingClient(hostIdentity, await tmp('forge-pair-'), url, u => new ws(u, { ca: tls.cert }), {
    onPairingPin: pin => { events.pin = pin; }, onPairRequest: async () => true,
    onSessionOpen: (peer, sid) => events.opened.push([peer, sid]), onSignal: m => events.signals.push(m)
  });
  await client.start(); t.after(() => client.stop());
  const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise(r => setTimeout(r, 15)); } throw new Error('timed out'); };
  await until(() => server.hub.connectedDeviceIds().includes(hostIdentity.deviceId));

  const inbox = []; const sock = new ws(url, { ca: tls.cert }); t.after(() => sock.close());
  let seq = 0; const send = (type, payload) => sock.send(env(type, ++seq, payload));
  sock.on('message', raw => { const m = JSON.parse(String(raw)); inbox.push(m); if (m.type === 'hello') send('auth', { role: 'receiver', deviceId: phone.deviceId, publicKey: phone.publicKey, name: 'Test phone', signature: phone.sign(authBytes('receiver', phone.deviceId, m.payload.nonce, 1)) }); });
  const got = type => until(() => inbox.find(m => m.type === type));

  client.openPairing(); await until(() => events.pin);
  await got('auth.ok'); send('pair.request', { pin: events.pin });
  await got('pair.accept');
  assert.ok(client.pairing.isAuthorized(phone.deviceId));

  const open = { requestedAt: Date.now() };
  send('session.open', { sessionId: 'sess_e2e00001', to: hostIdentity.deviceId, sequence: 1, data: open, signature: phone.sign(sessionSignatureBytes({ type: 'session.open', from: phone.deviceId, to: hostIdentity.deviceId, sessionId: 'sess_e2e00001', sequence: 1, payload: open, protocolVersion: 1 })) });
  await until(() => events.opened.length);
  assert.deepEqual(events.opened[0], [phone.deviceId, 'sess_e2e00001']);

  client.sendSession('sdp.offer', 'sess_e2e00001', phone.deviceId, { sdp: 'v=0 test' });
  const offer = await got('sdp.offer');
  assert.equal(offer.payload.data.sdp, 'v=0 test'); assert.equal(offer.payload.from, hostIdentity.deviceId);

  const answer = { sdp: 'v=0 answer' };
  send('sdp.answer', { sessionId: 'sess_e2e00001', to: hostIdentity.deviceId, sequence: 2, data: answer, signature: phone.sign(sessionSignatureBytes({ type: 'sdp.answer', from: phone.deviceId, to: hostIdentity.deviceId, sessionId: 'sess_e2e00001', sequence: 2, payload: answer, protocolVersion: 1 })) });
  await until(() => events.signals.find(m => m.type === 'sdp.answer'));
  assert.equal(events.signals[0].payload.sdp, 'v=0 answer');
});

test('wss: a client that does not trust the pinned certificate cannot connect', { skip: ws ? false : 'ws package not installed' }, async (t) => {
  const server = await startSignalingServer({ port: 0, host: '127.0.0.1', tls: generateSelfSignedCert() });
  t.after(() => server.close());
  const other = generateSelfSignedCert();
  const failed = await new Promise(resolve => { const s = new ws(`wss://127.0.0.1:${server.port}`, { ca: other.cert }); s.on('open', () => resolve(false)); s.on('error', () => resolve(true)); });
  assert.equal(failed, true);
});
