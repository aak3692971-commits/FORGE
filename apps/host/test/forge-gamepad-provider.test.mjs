import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_FORGE_GAMEPAD_NATIVE_MODULE,
  FORGE_GAMEPAD_BRIDGE_API_VERSION,
  ForgeGamepadProviderAdapter,
  loadForgeGamepadProvider
} from '../dist/input/forge-gamepad-provider.js';

const neutral = {
  buttons: 0, leftTrigger: 0, rightTrigger: 0,
  thumbLX: 0, thumbLY: 0, thumbRX: 0, thumbRY: 0
};

function fakeBridge(overrides = {}) {
  const calls = [];
  const device = {
    updateXusbReport(report) { calls.push(['update', report]); },
    releaseAll() { calls.push(['release']); },
    ...overrides.device
  };
  const bridge = {
    apiVersion: FORGE_GAMEPAD_BRIDGE_API_VERSION,
    openXusbDevice() { calls.push(['open']); return device; },
    ...overrides.bridge
  };
  return { bridge, device, calls };
}

test('provider adapter opens the injected XUSB device and forwards an immutable report snapshot', async () => {
  const { bridge, calls } = fakeBridge();
  const provider = loadForgeGamepadProvider({
    platform: 'win32', moduleName: 'mock-native', loadModule: () => bridge
  });
  assert.ok(provider instanceof ForgeGamepadProviderAdapter);
  const report = { ...neutral, buttons: 0x1000, thumbLX: 16384 };
  await provider.update(report);
  assert.deepEqual(calls[0], ['open']);
  assert.equal(calls[1][0], 'update');
  assert.deepEqual(calls[1][1], report);
  assert.equal(Object.isFrozen(calls[1][1]), true);
  report.buttons = 0;
  assert.equal(calls[1][1].buttons, 0x1000, 'native bridge receives a detached snapshot');
});

test('provider adapter forwards releaseAll to the native device', async () => {
  const { device, calls } = fakeBridge();
  const provider = new ForgeGamepadProviderAdapter(device);
  await provider.releaseAll();
  assert.deepEqual(calls, [['release']]);
});

test('provider adapter rejects out-of-range or non-integer XUSB reports before native calls', async () => {
  const { device, calls } = fakeBridge();
  const provider = new ForgeGamepadProviderAdapter(device);
  assert.throws(() => provider.update({ ...neutral, buttons: 0x10000 }), /buttons/);
  assert.throws(() => provider.update({ ...neutral, thumbLY: 1.5 }), /thumbLY/);
  assert.throws(() => provider.update({ ...neutral, leftTrigger: -1 }), /leftTrigger/);
  assert.equal(calls.length, 0);
});

test('provider loader never attempts a native module outside Windows', () => {
  let loaded = false;
  const provider = loadForgeGamepadProvider({
    platform: 'linux', loadModule() { loaded = true; return fakeBridge().bridge; }
  });
  assert.equal(provider, null);
  assert.equal(loaded, false);
});

test('provider loader fails closed for a missing native module', () => {
  const provider = loadForgeGamepadProvider({
    platform: 'win32', loadModule(name) { assert.equal(name, DEFAULT_FORGE_GAMEPAD_NATIVE_MODULE); throw new Error('module missing'); }
  });
  assert.equal(provider, null);
});

test('provider loader rejects an incompatible bridge API version', () => {
  const { bridge } = fakeBridge({ bridge: { apiVersion: 999 } });
  const provider = loadForgeGamepadProvider({
    platform: 'win32', loadModule: () => bridge
  });
  assert.equal(provider, null);
});

test('provider loader rejects devices that do not implement both required methods', () => {
  const bridge = { apiVersion: FORGE_GAMEPAD_BRIDGE_API_VERSION, openXusbDevice: () => ({ updateXusbReport() {} }) };
  const provider = loadForgeGamepadProvider({ platform: 'win32', loadModule: () => bridge });
  assert.equal(provider, null);
});
