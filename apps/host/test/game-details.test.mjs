import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { createEnvelope } from '../../../packages/shared/dist/index.js';
import { loadOrCreateIdentity, authBytes } from '../dist/networking/security.js';
import { SignalingHub } from '../dist/networking/signaling-server.js';

const tmp = prefix => mkdtemp(path.join(os.tmpdir(), prefix));
const env = (type, seq, payload) => JSON.stringify(createEnvelope(type, 'control_0001', seq, payload));
const fakeSocket = () => { const s = { sent: [], closed: null, send(d) { s.sent.push(JSON.parse(d)); }, close(c, r) { s.closed = { c, r }; } }; return s; };
const last = (s, type) => [...s.sent].reverse().find(m => m.type === type);
const GAME = 'game_' + 'a'.repeat(24);

async function setup(options) {
  const hub = new SignalingHub({ authTimeoutMs: 60000, ...options });
  const host = await loadOrCreateIdentity(await tmp('forge-gd-h-'));
  const phone = await loadOrCreateIdentity(await tmp('forge-gd-p-'));
  const hostSocket = fakeSocket();
  const hc = hub.connect(hostSocket, 'host-ip');
  hc.receive(env('auth', 0, { role: 'host', deviceId: host.deviceId, publicKey: host.publicKey, name: 'PC', signature: host.sign(authBytes('host', host.deviceId, hostSocket.sent[0].payload.nonce, 1)) }));
  hub.core.allowReceiver(host.deviceId, phone.deviceId);
  const phoneSocket = fakeSocket();
  const pc = hub.connect(phoneSocket, 'phone-ip');
  pc.receive(env('auth', 0, { role: 'receiver', deviceId: phone.deviceId, publicKey: phone.publicKey, name: 'Phone', targetHostId: host.deviceId, signature: phone.sign(authBytes('receiver', phone.deviceId, phoneSocket.sent[0].payload.nonce, 1)) }));
  return { hub, host, phone, hostSocket, phoneSocket, pc };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10));

test('phone gets sanitised game details and trimmed text', async () => {
  const { host, phoneSocket, pc } = await setup({
    detailsProvider: async id => id === GAME ? {
      id: GAME, title: 'Test Game', description: 'A'.repeat(20000), genres: ['Action', 'RPG'], developers: ['Dev'], publishers: ['Pub'],
      releaseDate: '2024-05-17', requirements: { minimum: 'Windows 10', recommended: '' }, screenshotCount: 99,
      ratings: [{ source: 'Steam', score: 90, outOf: 100, count: 1234 }]
    } : null
  });
  pc.receive(env('game.details.get', 1, { to: host.deviceId, gameId: GAME }));
  await settle();
  const reply = last(phoneSocket, 'game.details').payload;
  assert.equal(reply.gameId, GAME);
  assert.equal(reply.details.description.length, 12000);
  assert.deepEqual(reply.details.requirements, { minimum: 'Windows 10' });
  assert.equal(reply.details.screenshotCount, 12);
  assert.equal(reply.details.ratings[0].source, 'Steam');
  assert.deepEqual(reply.details.publishers, ['Pub']);
});

test('details for an unknown game give a clear error, not a hang', async () => {
  const { host, phoneSocket, pc } = await setup({ detailsProvider: async () => null });
  pc.receive(env('game.details.get', 1, { to: host.deviceId, gameId: GAME }));
  await settle();
  assert.equal(last(phoneSocket, 'error').payload.code, 'details_unavailable');
});

test('screenshot request is validated and answered', async () => {
  const calls = [];
  const { host, phoneSocket, pc } = await setup({ shotProvider: async (id, index) => { calls.push([id, index]); return { mime: 'image/jpeg', data: 'QUJD' }; } });
  pc.receive(env('shot.get', 1, { to: host.deviceId, gameId: GAME, index: 2 }));
  await settle();
  const reply = last(phoneSocket, 'shot.data').payload;
  assert.deepEqual([reply.gameId, reply.index, reply.mime, reply.data], [GAME, 2, 'image/jpeg', 'QUJD']);
  assert.deepEqual(calls, [[GAME, 2]]);
  for (const bad of [0, 13, 1.5, '1', -1]) {
    pc.receive(env('shot.get', 10, { to: host.deviceId, gameId: GAME, index: bad }));
    assert.equal(last(phoneSocket, 'error').payload.code, 'bad_message');
  }
  assert.equal(calls.length, 1);
});

test('only a paired phone can ask, and game ids must be well formed', async () => {
  const { hub, host, hostSocket, pc, phoneSocket } = await setup({ detailsProvider: async () => ({ id: GAME, title: 'x' }) });
  pc.receive(env('game.details.get', 1, { to: host.deviceId, gameId: '../../etc/passwd' }));
  assert.equal(last(phoneSocket, 'error').payload.code, 'bad_message');
  const stranger = await loadOrCreateIdentity(await tmp('forge-gd-s-'));
  const strangerSocket = fakeSocket();
  const sc = hub.connect(strangerSocket, 'x');
  sc.receive(env('auth', 0, { role: 'receiver', deviceId: stranger.deviceId, publicKey: stranger.publicKey, name: 'Stranger', targetHostId: host.deviceId, signature: stranger.sign(authBytes('receiver', stranger.deviceId, strangerSocket.sent[0].payload.nonce, 1)) }));
  sc.receive(env('game.details.get', 1, { to: host.deviceId, gameId: GAME }));
  sc.receive(env('shot.get', 2, { to: host.deviceId, gameId: GAME, index: 1 }));
  await settle();
  assert.equal(strangerSocket.sent.some(m => m.type === 'game.details' || m.type === 'shot.data'), false);
  assert.equal(last(strangerSocket, 'error').payload.code, 'forbidden');
  assert.equal(hostSocket.sent.some(m => m.type === 'game.details'), false);
});
