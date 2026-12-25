import assert from 'node:assert/strict';
import test from 'node:test';
import { applyGamepadEvent, createNeutralXusbReport } from '../dist/input/gamepad-report.js';
import { CompositeInputSink, VirtualGamepadSink } from '../dist/input/virtual-gamepad.js';

const padButton = (code, action, value) => ({ kind: 'gamepad-button', code, action, ...(value === undefined ? {} : { value }), sequence: 1, timestamp: 1000 });
const padAxis = (code, value) => ({ kind: 'gamepad-axis', code, action: 'move', value, sequence: 2, timestamp: 1000 });

test('XUSB neutral report starts with every control released', () => {
  assert.deepEqual(createNeutralXusbReport(), {
    buttons: 0, leftTrigger: 0, rightTrigger: 0, thumbLX: 0, thumbLY: 0, thumbRX: 0, thumbRY: 0
  });
});

test('XUSB button bits set and clear correctly', () => {
  const down = applyGamepadEvent(createNeutralXusbReport(), padButton('A', 'down'));
  assert.equal(down.buttons, 0x1000);
  const up = applyGamepadEvent(down, padButton('A', 'up'));
  assert.equal(up.buttons, 0);
  const dpad = applyGamepadEvent(createNeutralXusbReport(), padButton('DpadUp', 'down'));
  assert.equal(dpad.buttons, 0x0001);
});

test('XUSB triggers clamp pressure into the 0–255 range', () => {
  const half = applyGamepadEvent(createNeutralXusbReport(), padButton('L2', 'down', 0.5));
  assert.equal(half.leftTrigger, 128);
  const full = applyGamepadEvent(half, padButton('R2', 'down', 2));
  assert.equal(full.rightTrigger, 255);
  const released = applyGamepadEvent(full, padButton('L2', 'up'));
  assert.equal(released.leftTrigger, 0);
});

test('XUSB axes clamp range and invert Y to match XUSB convention', () => {
  let report = applyGamepadEvent(createNeutralXusbReport(), padAxis('LeftStickX', -2));
  assert.equal(report.thumbLX, -32768);
  report = applyGamepadEvent(report, padAxis('LeftStickY', -1));
  assert.equal(report.thumbLY, 32767);
  report = applyGamepadEvent(report, padAxis('RightStickY', 1));
  assert.equal(report.thumbRY, -32768);
});

test('XUSB mapper rejects unsupported controls and invalid axis actions', () => {
  assert.throws(() => applyGamepadEvent(createNeutralXusbReport(), padButton('Guide', 'down')), /Unsupported XUSB button/);
  assert.throws(() => applyGamepadEvent(createNeutralXusbReport(), { ...padAxis('LeftStickX', 0), action: 'down' }), /axis action must be move/);
});

test('virtual gamepad sink publishes complete reports and releases to neutral', async () => {
  const updates = [];
  let releaseCalls = 0;
  const provider = {
    update(report) { updates.push(structuredClone(report)); },
    releaseAll() { releaseCalls++; }
  };
  const sink = new VirtualGamepadSink({ platform: 'win32', provider });
  assert.equal(sink.available, true);
  await sink.send(padButton('A', 'down'));
  await sink.send(padAxis('LeftStickX', 0.4));
  await sink.releaseAll();
  assert.equal(updates.length, 3);
  assert.equal(updates[0].buttons, 0x1000);
  assert.equal(updates[1].thumbLX, Math.round(0.4 * 32767));
  assert.deepEqual(updates[2], createNeutralXusbReport());
  assert.equal(releaseCalls, 1);
});

test('virtual gamepad adapter is explicitly unavailable without a supported provider', async () => {
  const sink = new VirtualGamepadSink({ platform: 'win32', provider: null });
  assert.equal(sink.available, false);
  assert.match(sink.unavailableReason, /signed virtual-gamepad provider/);
  await assert.rejects(sink.send(padButton('A', 'down')), /provider and driver are required/);
});

test('composite sink routes keyboard and controller events to their matching sink', async () => {
  const keyboardEvents = [];
  const gamepadEvents = [];
  const keyboard = { send: event => keyboardEvents.push(event), releaseAll() {} };
  const gamepad = { send: event => gamepadEvents.push(event), releaseAll() {} };
  const composite = new CompositeInputSink(keyboard, gamepad);
  const key = { kind: 'key', code: 'KeyW', action: 'down', sequence: 1, timestamp: 1000 };
  const button = padButton('A', 'down');
  await composite.send(key);
  await composite.send(button);
  assert.deepEqual(keyboardEvents, [key]);
  assert.deepEqual(gamepadEvents, [button]);
  await assert.rejects(new CompositeInputSink(keyboard, null).send(button), /no supported gamepad driver/);
});


test('virtual gamepad serializes concurrent reports so no held buttons are lost', async () => {
  const updates = [];
  const provider = {
    async update(report) {
      updates.push(structuredClone(report));
      await new Promise(resolve => setTimeout(resolve, 10));
    },
    async releaseAll() {}
  };
  const sink = new VirtualGamepadSink({ platform: 'win32', provider });
  await Promise.all([
    sink.send(padButton('A', 'down')),
    sink.send(padButton('B', 'down'))
  ]);
  assert.equal(updates.length, 2);
  assert.equal(updates[0].buttons, 0x1000);
  assert.equal(updates[1].buttons, 0x3000, 'second report must retain the first button');
});

test('virtual gamepad release is ordered after pending controller updates', async () => {
  const updates = [];
  const provider = {
    async update(report) {
      updates.push(structuredClone(report));
      await new Promise(resolve => setTimeout(resolve, 5));
    },
    async releaseAll() { updates.push('released'); }
  };
  const sink = new VirtualGamepadSink({ platform: 'win32', provider });
  const sending = sink.send(padButton('A', 'down'));
  const releasing = sink.releaseAll();
  await Promise.all([sending, releasing]);
  assert.equal(updates[0].buttons, 0x1000);
  assert.deepEqual(updates[1], createNeutralXusbReport());
  assert.equal(updates[2], 'released');
});
