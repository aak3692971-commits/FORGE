import test from 'node:test';
import assert from 'node:assert/strict';

// The phone (android/app/.../network/CanonicalJson.kt) must write the signed arrays exactly as
// JSON.stringify does. If this contract changes, change the Kotlin writer and its smoke test too.
const cases = [
  ['a=rtpmap:96 H264/90000', '"a=rtpmap:96 H264/90000"'],
  ['UDP/TLS/RTP/SAVPF', '"UDP/TLS/RTP/SAVPF"'],
  ['q"uote \\ tab\t nl\n \u0001', '"q\\"uote \\\\ tab\\t nl\\n \\u0001"'],
  ['é 日本 😀', '"é 日本 😀"'],
  [12, '12'], [12.5, '12.5'], [0.0001, '0.0001'], [1e-7, '1e-7'], [1.5e21, '1.5e+21'], [-0, '0']
];

test('signed text is plain JSON.stringify output ("/" is never escaped, numbers use JS format)', () => {
  for (const [value, expected] of cases) assert.equal(JSON.stringify(value), expected);
});

test('a session signature array containing an SDP keeps its slashes', () => {
  const data = { type: 'answer', sdp: 'v=0\r\na=rtpmap:96 H264/90000\r\n' };
  const text = JSON.stringify(['FORGE-session', 1, 'sdp.answer', 'from', 'to', 'sess_12345678', 7, data]);
  assert.equal(text, '["FORGE-session",1,"sdp.answer","from","to","sess_12345678",7,{"type":"answer","sdp":"v=0\\r\\na=rtpmap:96 H264/90000\\r\\n"}]');
  assert.ok(!text.includes('\\/'));
});
