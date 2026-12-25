import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { createEnvelope } from '../../../packages/shared/dist/index.js';
import { loadOrCreateIdentity, authBytes } from '../dist/networking/security.js';
import { NetworkService, lanAddresses, buildPairingUri } from '../dist/networking/network-service.js';

const tmp = p => mkdtemp(path.join(os.tmpdir(), p));
const env = (type, seq, payload) => JSON.stringify(createEnvelope(type, 'control_0001', seq, payload));
let ws; try { ws = (await import('ws')).default; } catch { ws = null; }
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise(r => setTimeout(r, 15)); } throw new Error('timed out'); };

test('lanAddresses keeps only reachable IPv4 addresses', () => {
  const fake = () => ({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    wifi: [{ address: '192.168.1.20', family: 'IPv4', internal: false }, { address: 'fe80::1', family: 'IPv6', internal: false }],
    vpn: [{ address: '169.254.3.4', family: 'IPv4', internal: false }, { address: '10.0.0.5', family: 'IPv4', internal: false }]
  });
  assert.deepEqual(lanAddresses(fake), ['192.168.1.20', '10.0.0.5']);
});

test('pairing URI carries host, port, fingerprint to pin and the one-time PIN', () => {
  const uri = buildPairingUri({ addresses: ['192.168.1.20', '10.0.0.5'], port: 48600, fingerprint256: 'AB:CD:EF', pin: '123456', hostDeviceId: 'a'.repeat(32) });
  const u = new URL(uri);
  assert.equal(u.protocol, 'forge:'); assert.equal(u.searchParams.get('host'), '192.168.1.20,10.0.0.5');
  assert.equal(u.searchParams.get('port'), '48600'); assert.equal(u.searchParams.get('fp'), 'abcdef'); assert.equal(u.searchParams.get('pin'), '123456');
});

test('network service stays closed until pairing is opened, then pairs a phone and can revoke it', { skip: ws ? false : 'ws package not installed' }, async (t) => {
  const dir = await tmp('forge-net-'); const identity = await loadOrCreateIdentity(await tmp('forge-id-'));
  const paired = [];
  const svc = new NetworkService({ userDataDir: dir, identity, port: 0, interfaces: () => ({ eth: [{ address: '192.168.7.7', family: 'IPv4', internal: false }] }), onDevicePaired: d => paired.push(d) });
  t.after(() => svc.stop());
  assert.equal(svc.status().running, false);
  assert.deepEqual(await svc.listDevices(), []);

  const info = await svc.openPairing();
  assert.match(info.pin, /^\d{6}$/); assert.equal(info.hostDeviceId, identity.deviceId);
  assert.deepEqual(info.addresses, ['192.168.7.7']); assert.match(info.fingerprint256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.ok(info.uri.includes(`pin=${info.pin}`));
  const st = svc.status(); assert.equal(st.running, true); assert.equal(st.pairingOpen, true); assert.equal(st.hostConnected, true);

  const phone = await loadOrCreateIdentity(await tmp('forge-phone-'));
  const tls = await import('node:fs/promises').then(f => f.readFile(path.join(dir, 'tls', 'signaling-cert.pem'), 'utf8'));
  const inbox = []; const sock = new ws(`wss://127.0.0.1:${st.port}`, { ca: tls }); t.after(() => sock.close());
  let seq = 0; const send = (type, payload) => sock.send(env(type, ++seq, payload));
  sock.on('message', raw => { const m = JSON.parse(String(raw)); inbox.push(m); if (m.type === 'hello') send('auth', { role: 'receiver', deviceId: phone.deviceId, publicKey: phone.publicKey, name: 'Pixel test', signature: phone.sign(authBytes('receiver', phone.deviceId, m.payload.nonce, 1)) }); });
  await until(() => inbox.find(m => m.type === 'auth.ok'));
  send('pair.request', { pin: '000000' === info.pin ? '000001' : '000000' });
  await until(() => inbox.find(m => m.type === 'error' && m.payload.code === 'invalid_pin'));
  send('pair.request', { pin: info.pin });
  await until(() => inbox.find(m => m.type === 'pair.accept'));

  assert.equal(paired.length, 1); assert.equal(paired[0].name, 'Pixel test');
  assert.equal(svc.status().pairingOpen, false);
  const list = await svc.listDevices(); assert.equal(list.length, 1); assert.equal(list[0].deviceId, phone.deviceId);

  assert.equal(await svc.revokeDevice(phone.deviceId), true);
  await until(() => inbox.find(m => m.type === 'error' && m.payload.code === 'revoked'));
  assert.deepEqual(await svc.listDevices(), []);
  await svc.stop(); assert.equal(svc.status().running, false);
});

test('a refused pairing request is not stored', { skip: ws ? false : 'ws package not installed' }, async (t) => {
  const dir = await tmp('forge-net2-'); const identity = await loadOrCreateIdentity(await tmp('forge-id2-'));
  const svc = new NetworkService({ userDataDir: dir, identity, port: 0, interfaces: () => ({}), approvePairing: () => false });
  t.after(() => svc.stop());
  const info = await svc.openPairing(); const st = svc.status();
  const phone = await loadOrCreateIdentity(await tmp('forge-phone2-'));
  const cert = await import('node:fs/promises').then(f => f.readFile(path.join(dir, 'tls', 'signaling-cert.pem'), 'utf8'));
  const inbox = []; const sock = new ws(`wss://127.0.0.1:${st.port}`, { ca: cert }); t.after(() => sock.close());
  let seq = 0; const send = (type, payload) => sock.send(env(type, ++seq, payload));
  sock.on('message', raw => { const m = JSON.parse(String(raw)); inbox.push(m); if (m.type === 'hello') send('auth', { role: 'receiver', deviceId: phone.deviceId, publicKey: phone.publicKey, name: 'Nope', signature: phone.sign(authBytes('receiver', phone.deviceId, m.payload.nonce, 1)) }); });
  await until(() => inbox.find(m => m.type === 'auth.ok'));
  send('pair.request', { pin: info.pin });
  await until(() => inbox.find(m => m.type === 'pair.reject'));
  assert.deepEqual(await svc.listDevices(), []);
});

test('a failed start releases the server so a retry starts cleanly', { skip: ws ? false : 'ws package not installed' }, async (t) => {
  const dir = await tmp('forge-net-fail-'); const identity = await loadOrCreateIdentity(await tmp('forge-id-'));
  let attempts = 0;
  const svc = new NetworkService({
    userDataDir: dir, identity, port: 0,
    interfaces: () => ({ eth: [{ address: '192.168.7.8', family: 'IPv4', internal: false }] }),
    loadWs: async () => { attempts += 1; if (attempts === 1) throw new Error('ws failed to load'); return (await import('ws')).default; }
  });
  t.after(() => svc.stop());
  await assert.rejects(() => svc.start(), /ws failed to load/);
  assert.equal(svc.running, false, 'no listening server may be left behind after a failed start');
  assert.match(svc.status().error ?? '', /ws failed to load/);
  await svc.start();
  assert.equal(attempts, 2, 'the retry must really start again');
  assert.equal(svc.running, true);
  const info = await svc.openPairing();
  assert.match(info.pin, /^\d{6}$/);
  assert.equal(svc.status().error, null);
});

test('a second start() while the first is still running waits for it', { skip: ws ? false : 'ws package not installed' }, async (t) => {
  const dir = await tmp('forge-net-race-'); const identity = await loadOrCreateIdentity(await tmp('forge-id-'));
  const svc = new NetworkService({ userDataDir: dir, identity, port: 0, interfaces: () => ({ eth: [{ address: '192.168.7.9', family: 'IPv4', internal: false }] }) });
  t.after(() => svc.stop());
  const first = svc.start(); const second = svc.start();
  assert.equal(first, second, 'both callers share one startup');
  await second;
  assert.ok(svc.signaling, 'the host client must exist as soon as start() resolves');
  assert.equal((await svc.openPairing()).pin.length, 6);
});
