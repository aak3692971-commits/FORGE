import assert from 'node:assert/strict';
import test from 'node:test';
import { midForMlineIndex, mlineIndexForMid } from '../dist/webrtc/sdp-mids.js';

const SDP = [
  'v=0', 'o=- 1 0 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=group:BUNDLE video audio 2',
  'm=video 9 UDP/TLS/RTP/SAVPF 96', 'c=IN IP4 0.0.0.0', 'a=mid:video', 'a=sendonly',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=mid:audio',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'a=mid:2', ''
].join('\r\n');

test('m-line index is found from the mid, in order', () => {
  assert.equal(mlineIndexForMid(SDP, 'video'), 0);
  assert.equal(mlineIndexForMid(SDP, 'audio'), 1);
  assert.equal(mlineIndexForMid(SDP, '2'), 2);
});

test('mid is found from the index', () => {
  assert.equal(midForMlineIndex(SDP, 0), 'video');
  assert.equal(midForMlineIndex(SDP, 1), 'audio');
  assert.equal(midForMlineIndex(SDP, 2), '2');
});

test('the BUNDLE group line is not mistaken for a media section', () => {
  assert.equal(mlineIndexForMid(SDP, 'BUNDLE'), null);
});

test('unknown or missing inputs give null, never a guess', () => {
  assert.equal(mlineIndexForMid(SDP, 'nope'), null);
  assert.equal(mlineIndexForMid(null, 'video'), null);
  assert.equal(mlineIndexForMid(SDP, null), null);
  assert.equal(midForMlineIndex(SDP, 9), null);
  assert.equal(midForMlineIndex(SDP, -1), null);
  assert.equal(midForMlineIndex(SDP, 1.5), null);
  assert.equal(midForMlineIndex('', 0), null);
});

test('LF-only line endings work too', () => {
  assert.equal(mlineIndexForMid(SDP.replace(/\r\n/g, '\n'), 'audio'), 1);
});
