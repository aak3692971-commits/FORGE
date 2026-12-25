import assert from 'node:assert/strict';
import test from 'node:test';
import { NodeDataChannelTransport } from '../dist/webrtc/node-datachannel-transport.js';

class FakeDataChannel {
  constructor(label) { this.label = label; this.closedHandler = null; this.messageHandler = null; this.open = true; }
  getLabel() { return this.label; }
  sendMessage() { return true; }
  isOpen() { return this.open; }
  close() { this.open = false; this.closedHandler?.(); }
  onOpen() {}
  onClosed(handler) { this.closedHandler = handler; }
  onMessage(handler) { this.messageHandler = handler; }
}

class FakeTrack {
  isOpen() { return true; }
  sendMessageBinary() { return true; }
  close() {}
}

class FakePeerConnection {
  constructor() { this.inputChannel = null; }
  close() {}
  setLocalDescription() {}
  setRemoteDescription() {}
  addRemoteCandidate() {}
  createDataChannel(label) { this.inputChannel = new FakeDataChannel(label); return this.inputChannel; }
  addTrack() { return new FakeTrack(); }
  onLocalDescription() {}
  onLocalCandidate() {}
  onStateChange() {}
  onDataChannel() {}
}

class FakeMedia {
  addSSRC() {}
  addH264Codec() {}
  addOpusCodec() { return 'audio'; }
}

const fakeNative = {
  PeerConnection: FakePeerConnection,
  Video: FakeMedia,
  Audio: FakeMedia
};

test('native input-channel close notifications reach the host input router', async () => {
  let wrappedChannel;
  const transport = new NodeDataChannelTransport(fakeNative, {}, {
    onIceCandidate() {},
    onState() {},
    onInputChannel(channel) { wrappedChannel = channel; }
  });
  assert.ok(wrappedChannel);
  let closed = 0;
  wrappedChannel.onClosed(() => { closed += 1; });
  const nativeChannel = transport['pc'].inputChannel;
  nativeChannel.close();
  assert.equal(closed, 1);
  await transport.close();
});
