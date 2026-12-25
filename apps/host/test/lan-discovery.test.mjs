import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import test from 'node:test';
import { DISCOVERY_PROBE, buildDiscoveryReply, isDiscoveryProbe, startDiscoveryResponder } from '../dist/networking/lan-discovery.js';

const HOST_ID = 'a'.repeat(32);

function ask(port, payload, waitMs = 250) {
  return new Promise(resolve => {
    const socket = dgram.createSocket('udp4');
    const replies = [];
    socket.on('message', m => replies.push(m.toString('utf8')));
    socket.send(payload, port, '127.0.0.1', () => setTimeout(() => { socket.close(); resolve(replies); }, waitMs));
  });
}

test('reply holds only the public id and the signaling port', () => {
  const reply = JSON.parse(buildDiscoveryReply(HOST_ID, 48600));
  assert.deepEqual(reply, { forge: 1, id: HOST_ID, port: 48600 });
});

test('reply can also carry the certificate fingerprint so a phone can pair with only the PIN', () => {
  const colon = Array.from({ length: 32 }, (_, i) => (i * 7 % 256).toString(16).padStart(2, '0').toUpperCase()).join(':');
  const reply = JSON.parse(buildDiscoveryReply(HOST_ID, 48600, colon));
  assert.deepEqual(reply, { forge: 1, id: HOST_ID, port: 48600, fp: colon.replace(/:/g, '').toLowerCase() });
  assert.match(reply.fp, /^[0-9a-f]{64}$/);
  // A malformed value is dropped, never forwarded to the phone.
  assert.deepEqual(JSON.parse(buildDiscoveryReply(HOST_ID, 48600, 'not-a-fingerprint')), { forge: 1, id: HOST_ID, port: 48600 });
});

test('responder puts the live fingerprint in its UDP answer', async () => {
  const fp = 'ab'.repeat(32);
  const responder = await startDiscoveryResponder({ hostDeviceId: HOST_ID, getSignalingPort: () => 48600, getFingerprint: () => fp, port: 0, bindAddress: '127.0.0.1' });
  try {
    const replies = await ask(responder.port, DISCOVERY_PROBE);
    assert.deepEqual(JSON.parse(replies[0]), { forge: 1, id: HOST_ID, port: 48600, fp });
  } finally { await responder.close(); }
});

test('only the exact probe is accepted', () => {
  assert.equal(isDiscoveryProbe(Buffer.from(DISCOVERY_PROBE)), true);
  assert.equal(isDiscoveryProbe(Buffer.from(`${DISCOVERY_PROBE}\n`)), true);
  assert.equal(isDiscoveryProbe(Buffer.from('hello')), false);
  assert.equal(isDiscoveryProbe(Buffer.from(DISCOVERY_PROBE + 'x'.repeat(100))), false);
});

test('responder answers a probe over real UDP and ignores everything else', async () => {
  const responder = await startDiscoveryResponder({ hostDeviceId: HOST_ID, getSignalingPort: () => 48600, port: 0, bindAddress: '127.0.0.1' });
  assert.ok(responder);
  try {
    const replies = await ask(responder.port, DISCOVERY_PROBE);
    assert.equal(replies.length, 1);
    assert.deepEqual(JSON.parse(replies[0]), { forge: 1, id: HOST_ID, port: 48600 });
    assert.deepEqual(await ask(responder.port, 'not a probe'), []);
  } finally { await responder.close(); }
});

test('responder stays silent until the signaling server has a port', async () => {
  let port = null;
  const responder = await startDiscoveryResponder({ hostDeviceId: HOST_ID, getSignalingPort: () => port, port: 0, bindAddress: '127.0.0.1' });
  try {
    assert.deepEqual(await ask(responder.port, DISCOVERY_PROBE), []);
    port = 51000;
    const replies = await ask(responder.port, DISCOVERY_PROBE);
    assert.equal(JSON.parse(replies[0]).port, 51000);
  } finally { await responder.close(); }
});

test('a flood from one address gets a bounded number of replies', async () => {
  const responder = await startDiscoveryResponder({ hostDeviceId: HOST_ID, getSignalingPort: () => 48600, port: 0, bindAddress: '127.0.0.1' });
  try {
    const socket = dgram.createSocket('udp4');
    let count = 0;
    socket.on('message', () => { count++; });
    for (let i = 0; i < 40; i++) socket.send(DISCOVERY_PROBE, responder.port, '127.0.0.1');
    await new Promise(r => setTimeout(r, 400));
    socket.close();
    assert.ok(count >= 1 && count <= 4, `expected 1..4 replies, got ${count}`);
  } finally { await responder.close(); }
});

test('a busy port disables discovery instead of throwing', async () => {
  const blocker = dgram.createSocket('udp4');
  await new Promise(resolve => blocker.bind(0, '127.0.0.1', resolve));
  const warnings = [];
  try {
    const responder = await startDiscoveryResponder({ hostDeviceId: HOST_ID, getSignalingPort: () => 1, port: blocker.address().port, bindAddress: '127.0.0.1', log: (l, m) => warnings.push([l, m]) });
    assert.equal(responder, null);
    assert.equal(warnings[0][0], 'WARN');
  } finally { blocker.close(); }
});
