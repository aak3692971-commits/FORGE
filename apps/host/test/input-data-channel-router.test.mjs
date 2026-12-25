import assert from 'node:assert/strict';
import test from 'node:test';
import { InputDataChannelRouter } from '../dist/input/input-data-channel.js';
import { encodeInputFrame, INPUT_CHANNEL } from '../../../packages/shared/dist/index.js';

function makeChannel() {
  let messageHandler = null;
  let closeHandler = null;
  return {
    label: INPUT_CHANNEL,
    send() {},
    onMessage(handler) { messageHandler = handler; },
    onClosed(handler) { closeHandler = handler; },
    close() { closeHandler?.(); },
    emit(data) { messageHandler?.(data); }
  };
}

test('input router reports native sink failures and resolves false instead of rejecting', async () => {
  const logs = [];
  const router = new InputDataChannelRouter({
    async handle() { throw new Error('Windows SendInput unavailable'); }
  }, (name, fields) => logs.push({ name, fields }));
  const event = { kind: 'key', action: 'down', code: 'KeyW', sequence: 7, timestamp: 1000 };
  assert.equal(await router.handle(encodeInputFrame(event)), false);
  assert.equal(logs[0].name, 'input_frame_failed');
  assert.equal(logs[0].fields.sequence, 7);
  assert.match(logs[0].fields.reason, /SendInput unavailable/);
});

test('data-channel message callback absorbs sink errors without unhandled rejection', async () => {
  const logs = [];
  const router = new InputDataChannelRouter({ async handle() { throw new Error('driver missing'); } }, name => logs.push(name));
  const channel = makeChannel();
  router.attach(channel);
  channel.emit(encodeInputFrame({ kind: 'key', action: 'down', code: 'KeyW', sequence: 8, timestamp: 1000 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(logs, ['input_frame_failed']);
});


test('input data-channel frames are processed serially in arrival order', async () => {
  const received = [];
  const input = {
    async handle(event) {
      if (event.sequence === 1) await new Promise(resolve => setTimeout(resolve, 25));
      received.push(event.sequence);
      return true;
    }
  };
  const router = new InputDataChannelRouter(input);
  const channel = makeChannel();
  router.attach(channel);
  channel.emit(encodeInputFrame({ kind: 'key', action: 'down', code: 'KeyW', sequence: 1, timestamp: 1000 }));
  channel.emit(encodeInputFrame({ kind: 'key', action: 'up', code: 'KeyW', sequence: 2, timestamp: 1001 }));
  await router.detach();
  assert.deepEqual(received, [1, 2]);
});

test('detaching ignores stale channel callbacks and drains accepted frames before reset', async () => {
  const received = [];
  let releaseFirst;
  const firstFrame = new Promise(resolve => { releaseFirst = resolve; });
  const input = {
    async handle(event) {
      if (event.sequence === 1) await firstFrame;
      received.push(event.sequence);
      return true;
    }
  };
  const router = new InputDataChannelRouter(input);
  const channel = makeChannel();
  router.attach(channel);
  channel.emit(encodeInputFrame({ kind: 'key', action: 'down', code: 'KeyW', sequence: 1, timestamp: 1000 }));
  const detached = router.detach();
  channel.emit(encodeInputFrame({ kind: 'key', action: 'up', code: 'KeyW', sequence: 2, timestamp: 1001 }));
  releaseFirst();
  await detached;
  assert.deepEqual(received, [1]);
});


test('unexpected input data-channel closure resets held controls after accepted frames drain', async () => {
  const order = [];
  const input = {
    async handle(event) { order.push(`event:${event.sequence}`); return true; },
    async reset() { order.push('reset'); }
  };
  const router = new InputDataChannelRouter(input);
  const channel = makeChannel();
  router.attach(channel);
  channel.emit(encodeInputFrame({ kind: 'key', action: 'down', code: 'KeyW', sequence: 1, timestamp: 1000 }));
  channel.close();
  await router.detach();
  assert.deepEqual(order, ['event:1', 'reset']);
});
