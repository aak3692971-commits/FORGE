import assert from 'node:assert/strict';
import test from 'node:test';
import { WindowsInputSink, windowsInputConstants } from '../dist/input/windows-send-input.js';

function makeApi(overrides = {}) {
  const sent = [];
  return {
    sent,
    inputSize: 40,
    sendInputs(records) {
      sent.push(...records);
      return overrides.inserted ?? records.length;
    },
    mapVirtualKey(virtualKey) {
      return overrides.scanCodes?.[virtualKey] ?? (virtualKey & 0xff);
    },
    getSystemMetric(index) {
      if (index === windowsInputConstants.SYSTEM_METRIC_VIRTUAL_SCREEN_WIDTH) return 1920;
      if (index === windowsInputConstants.SYSTEM_METRIC_VIRTUAL_SCREEN_HEIGHT) return 1080;
      return 0;
    }
  };
}

const keyEvent = (code, action) => ({ kind: 'key', code, action, sequence: 1, timestamp: 1000 });
const mouseButton = (code, action) => ({ kind: 'mouse-button', code, action, sequence: 2, timestamp: 1000 });

test('Windows keyboard sink emits scan-code down/up events', async () => {
  const api = makeApi();
  const sink = new WindowsInputSink({ platform: 'win32', api });
  assert.equal(sink.available, true);
  await sink.send(keyEvent('KeyW', 'down'));
  await sink.send(keyEvent('KeyW', 'up'));
  assert.equal(api.sent.length, 2);
  assert.equal(api.sent[0].type, windowsInputConstants.INPUT_KEYBOARD);
  assert.equal(api.sent[0].u.ki.wVk, 0);
  assert.equal(api.sent[0].u.ki.wScan, 0x57);
  assert.equal(api.sent[0].u.ki.dwFlags, windowsInputConstants.KEYEVENTF_SCANCODE);
  assert.equal(api.sent[1].u.ki.dwFlags, windowsInputConstants.KEYEVENTF_SCANCODE | windowsInputConstants.KEYEVENTF_KEYUP);
});

test('Windows keyboard sink marks extended scan codes correctly', async () => {
  const api = makeApi({ scanCodes: { 0x26: 0xe048 } });
  const sink = new WindowsInputSink({ platform: 'win32', api });
  await sink.send(keyEvent('ArrowUp', 'down'));
  assert.equal(api.sent[0].u.ki.wScan, 0x48);
  assert.equal(api.sent[0].u.ki.dwFlags, windowsInputConstants.KEYEVENTF_SCANCODE | windowsInputConstants.KEYEVENTF_EXTENDEDKEY);
});

test('Windows mouse sink emits absolute virtual-desktop movement and clamps coordinates', async () => {
  const api = makeApi();
  const sink = new WindowsInputSink({ platform: 'win32', api });
  await sink.send({ kind: 'mouse-move', action: 'move', code: 'MouseMove', x: 1.4, y: -0.2, sequence: 3, timestamp: 1000 });
  const record = api.sent[0];
  assert.equal(record.type, windowsInputConstants.INPUT_MOUSE);
  assert.equal(record.u.mi.dx, 65535);
  assert.equal(record.u.mi.dy, 0);
  assert.equal(record.u.mi.dwFlags, windowsInputConstants.MOUSEEVENTF_MOVE | windowsInputConstants.MOUSEEVENTF_ABSOLUTE | windowsInputConstants.MOUSEEVENTF_VIRTUALDESK);
});

test('Windows mouse sink emits buttons, X buttons and wheel pulses', async () => {
  const api = makeApi();
  const sink = new WindowsInputSink({ platform: 'win32', api });
  await sink.send(mouseButton('MouseLeft', 'down'));
  await sink.send(mouseButton('MouseBack', 'down'));
  await sink.send(mouseButton('MouseWheelUp', 'down'));
  assert.equal(api.sent[0].u.mi.dwFlags, 0x0002);
  assert.equal(api.sent[1].u.mi.dwFlags, 0x0080);
  assert.equal(api.sent[1].u.mi.mouseData, 1);
  assert.equal(api.sent[2].u.mi.dwFlags, windowsInputConstants.MOUSEEVENTF_WHEEL);
  assert.equal(api.sent[2].u.mi.mouseData, 120);
});

test('releaseAll releases every held key and mouse button', async () => {
  const api = makeApi();
  const sink = new WindowsInputSink({ platform: 'win32', api });
  await sink.send(keyEvent('KeyW', 'down'));
  await sink.send(mouseButton('MouseLeft', 'down'));
  await sink.releaseAll();
  assert.equal(api.sent.length, 4);
  assert.equal(api.sent[2].u.ki.dwFlags & windowsInputConstants.KEYEVENTF_KEYUP, windowsInputConstants.KEYEVENTF_KEYUP);
  assert.equal(api.sent[3].u.mi.dwFlags, 0x0004);
  await sink.releaseAll();
  assert.equal(api.sent.length, 4, 'second releaseAll should be idempotent');
});

test('Windows sink reports unsupported platforms and native insertion failures', async () => {
  const linux = new WindowsInputSink({ platform: 'linux' });
  assert.equal(linux.available, false);
  assert.match(linux.unavailableReason, /only on Windows/);
  await assert.rejects(linux.send(keyEvent('KeyW', 'down')), /requires Windows/);

  const failed = new WindowsInputSink({ platform: 'win32', api: makeApi({ inserted: 0 }) });
  await assert.rejects(failed.send(keyEvent('KeyW', 'down')), /UIPI/);
});

test('Windows sink rejects unmappable key codes and invalid desktop dimensions', async () => {
  const noScanCode = new WindowsInputSink({ platform: 'win32', api: makeApi({ scanCodes: { 0x41: 0 } }) });
  await assert.rejects(noScanCode.send(keyEvent('KeyA', 'down')), /could not map/);
  const badDesktopApi = makeApi();
  badDesktopApi.getSystemMetric = () => 0;
  const badDesktop = new WindowsInputSink({ platform: 'win32', api: badDesktopApi });
  await assert.rejects(badDesktop.send({ kind: 'mouse-move', action: 'move', code: 'MouseMove', x: 0.5, y: 0.5, sequence: 4, timestamp: 1000 }), /desktop size/);
});
