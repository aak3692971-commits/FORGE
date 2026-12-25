import test from 'node:test';
import assert from 'node:assert/strict';
import { planRoutes, sameNetwork } from '../dist/engine/route-planner.js';
import { buildSunshineConfig, makeLogin } from '../dist/engine/sunshine-manager.js';

const lan = [{ address: '192.168.1.20', netmask: '255.255.255.0' }, { address: '169.254.3.4', netmask: '255.255.0.0' }];

test('same Wi-Fi: the PC local address comes first, internet address is the backup', () => {
  const r = planRoutes({ lan, publicAddress: '203.0.113.9' }, '192.168.1.55');
  assert.deepEqual(r, [{ kind: 'home', address: '192.168.1.20' }, { kind: 'away', address: '203.0.113.9' }]);
});

test('different network: internet address, never a home address first', () => {
  const r = planRoutes({ lan, publicAddress: '203.0.113.9' }, '10.20.30.40');
  assert.equal(r[0].kind, 'away');
  assert.equal(r[0].address, '203.0.113.9');
});

test('a private VPN address is tried before the internet address', () => {
  const r = planRoutes({ lan, publicAddress: '203.0.113.9', vpnAddress: '100.64.0.7' }, null);
  assert.deepEqual(r.map(x => x.kind), ['vpn', 'away', 'home']);
});

test('bad addresses are dropped and link-local ones are never offered', () => {
  const r = planRoutes({ lan, publicAddress: 'not-an-ip', vpnAddress: '999.1.1.1' }, '192.168.1.55');
  assert.deepEqual(r, [{ kind: 'home', address: '192.168.1.20' }]);
  assert.equal(sameNetwork('192.168.2.5', lan[0]), false);
});

test('engine settings: local-only web page, router ports follow the setting, no injection through the name', () => {
  const on = buildSunshineConfig({ name: 'My PC\nupnp = disabled', upnp: true });
  assert.match(on, /origin_web_ui_allowed = pc/);
  assert.match(on, /upnp = enabled/);
  assert.equal((on.match(/upnp =/g) ?? []).length, 1);
  assert.match(buildSunshineConfig({ name: 'x', upnp: false }), /upnp = disabled/);
});

test('generated engine logins are random and long', () => {
  const a = makeLogin(), b = makeLogin();
  assert.notEqual(a.password, b.password);
  assert.ok(a.password.length >= 30);
});
