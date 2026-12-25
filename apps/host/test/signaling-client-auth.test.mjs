import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { loadOrCreateIdentity } from '../dist/networking/security.js';
import { SignalingClient } from '../dist/networking/signaling-client.js';

class FakeTransport {
  readyState = 1;
  sent = [];
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;
  send(data) { this.sent.push(JSON.parse(String(data))); }
  close() { this.readyState = 3; this.onclose?.(); }
  message(value) { this.onmessage?.({ data: JSON.stringify(value) }); }
}

test('host is not connected until authenticated and pairing PIN follows pair.open', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forge-signaling-client-'));
  const identity = await loadOrCreateIdentity(path.join(root, 'identity'));
  const transport = new FakeTransport();
  const statuses = [];
  const pairingPins = [];
  const client = new SignalingClient(
    identity,
    path.join(root, 'pairing'),
    'wss://127.0.0.1:48600',
    () => transport,
    {
      onStatus: status => statuses.push(status),
      onPairingPin: (pin, expiresAt) => pairingPins.push({ pin, expiresAt })
    }
  );

  await client.start();
  transport.onopen?.();
  assert.equal(client.isAuthenticated, false, 'opening the WebSocket must not count as authentication');
  assert.throws(() => client.openPairing(), /not authenticated/);

  transport.message({ type: 'hello', payload: { nonce: 'server-nonce-123' } });
  assert.equal(transport.sent.at(-1)?.type, 'auth');
  assert.equal(client.isAuthenticated, false, 'sending auth must not count as authentication');
  assert.notEqual(statuses.at(-1), 'connected');

  transport.message({ type: 'auth.ok', payload: { deviceId: identity.deviceId, role: 'host' } });
  assert.equal(client.isAuthenticated, true);
  assert.equal(statuses.at(-1), 'connected');

  client.openPairing();
  assert.equal(transport.sent.at(-1)?.type, 'pair.open');
  transport.message({ type: 'pair.opened', payload: { pin: '123456', expiresAt: Date.now() + 60_000 } });
  assert.deepEqual(pairingPins, [{ pin: '123456', expiresAt: pairingPins[0]?.expiresAt }]);
  assert.ok(pairingPins[0].expiresAt > Date.now());
  client.stop();
});

test('unsolicited auth.ok cannot mark the host as authenticated', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forge-signaling-unsolicited-'));
  const identity = await loadOrCreateIdentity(path.join(root, 'identity'));
  const transport = new FakeTransport();
  const errors = [];
  const client = new SignalingClient(identity, path.join(root, 'pairing'), 'wss://127.0.0.1:48600', () => transport, {
    onError: code => errors.push(code)
  });
  await client.start();
  transport.message({ type: 'auth.ok', payload: { deviceId: identity.deviceId, role: 'host' } });
  assert.equal(client.isAuthenticated, false);
  assert.deepEqual(errors, ['host_auth_reply_mismatch']);
  client.stop();
});

test('WebSocket transport errors are surfaced with diagnostic detail', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forge-signaling-transport-error-'));
  const identity = await loadOrCreateIdentity(path.join(root, 'identity'));
  const transport = new FakeTransport();
  const errors = [];
  const client = new SignalingClient(identity, path.join(root, 'pairing'), 'wss://127.0.0.1:48600', () => transport, {
    onError: code => errors.push(code)
  });
  await client.start();
  transport.onerror?.({ message: 'self signed certificate' });
  assert.ok(errors.some(error => error.includes('self signed certificate')));
  client.stop();
});
