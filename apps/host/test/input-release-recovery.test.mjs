import assert from 'node:assert/strict';
import test from 'node:test';
import { CompositeInputSink, VirtualGamepadSink } from '../dist/input/virtual-gamepad.js';
import { createNeutralXusbReport } from '../dist/input/gamepad-report.js';

const boom = new Error('simulated release failure');

test('composite teardown attempts gamepad release when keyboard release fails', async () => {
  let gamepadReleased = false;
  const sink = new CompositeInputSink(
    { async send() {}, async releaseAll() { throw boom; } },
    { async send() {}, async releaseAll() { gamepadReleased = true; } }
  );
  await assert.rejects(sink.releaseAll(), error => error === boom);
  assert.equal(gamepadReleased, true);
});

test('composite teardown reports both release failures without skipping either sink', async () => {
  let keyboardReleased = false;
  let gamepadReleased = false;
  const sink = new CompositeInputSink(
    { async send() {}, async releaseAll() { keyboardReleased = true; throw new Error('keyboard'); } },
    { async send() {}, async releaseAll() { gamepadReleased = true; throw new Error('gamepad'); } }
  );
  await assert.rejects(sink.releaseAll(), error => error instanceof AggregateError && error.errors.length === 2);
  assert.equal(keyboardReleased, true);
  assert.equal(gamepadReleased, true);
});

test('virtual gamepad calls driver release even when neutral report update fails', async () => {
  let releaseCalled = false;
  const sink = new VirtualGamepadSink({
    platform: 'win32',
    provider: {
      async update(report) {
        assert.deepEqual(report, createNeutralXusbReport());
        throw boom;
      },
      async releaseAll() { releaseCalled = true; }
    }
  });
  await assert.rejects(sink.releaseAll(), error => error === boom);
  assert.equal(releaseCalled, true);
});
