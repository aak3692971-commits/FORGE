import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDiagnosticsBundle, redactDiagnosticsText } from '../dist/performance/diagnostics-export.js';

const base = {
  generatedAt: '2026-12-06T00:00:00.000Z', appVersion: '0.0.7', platform: 'win32', arch: 'x64',
  nodeVersion: '22', electronVersion: '38', osRelease: '10.0', appPackaged: false,
  stats: { cpuPercent: 22, ramPercent: 48, cpuThreads: 16, ramTotalGb: 32 },
  gpu: { status: 'not-reported', source: null, vendorSupport: 'nvidia-live' },
  stream: { hostSessionState: 'idle', encoderPreference: 'auto', qualityPreset: '1080p' },
  network: { stunConfigured: true, turnConfigured: true, remoteAccessEnabled: true },
  logs: ''
};

test('diagnostics bundle contains bounded allow-listed runtime/system fields', () => {
  const bundle = buildDiagnosticsBundle(base);
  assert.equal(bundle.app, 'FORGE Prototype');
  assert.equal(bundle.runtime.appVersion, '0.0.7');
  assert.equal(bundle.system.cpuPercent, 22);
  assert.equal(bundle.network.turnConfigured, true);
  assert.equal('config' in bundle, false);
});

test('structured log secrets and identifiers are scrubbed recursively', () => {
  const input = { ...base, logs: JSON.stringify({ message: 'network ready', meta: { password: 'pw-123', token: 'tok-123', pin: '123456', deviceId: 'device-secret', sessionId: 'session-secret', username: 'name', safeCount: 4 } }) };
  const logs = buildDiagnosticsBundle(input).logs;
  for (const secret of ['pw-123', 'tok-123', '123456', 'device-secret', 'session-secret', 'name']) assert.equal(logs.includes(secret), false);
  assert.equal(logs.includes('[REDACTED]'), true);
  assert.equal(logs.includes('safeCount'), true);
});

test('free-form logs redact bearer credentials, TURN credentials and key=value secrets', () => {
  const value = redactDiagnosticsText('Authorization: Bearer abc.def token=tok turn:user:pass@relay.example pin=112233');
  for (const secret of ['abc.def', 'tok', 'user:pass', '112233']) assert.equal(value.includes(secret), false);
});

test('invalid metric values are reported as null rather than trusted', () => {
  const bundle = buildDiagnosticsBundle({ ...base, stats: { cpuPercent: 900, ramPercent: -1 } });
  assert.equal(bundle.system.cpuPercent, null);
  assert.equal(bundle.system.ramPercent, null);
});


test('local Windows and Unix file paths are not disclosed in exported logs', () => {
  const logs = redactDiagnosticsText('failed at C:\\Users\\Alice Smith\\AppData\\Roaming\\FORGE\\log.txt and /home/alice/.config/forge/config.json');
  assert.equal(logs.includes('Alice Smith'), false);
  assert.equal(logs.includes('/home/alice'), false);
  assert.equal(logs.includes('[LOCAL_PATH]'), true);
});

test('path-like structured fields are removed from exported diagnostics', () => {
  const input = { ...base, logs: JSON.stringify({ executablePath: 'C:\\Games\\game.exe', cwd: '/home/alice/project', safeMode: true }) };
  const logs = buildDiagnosticsBundle(input).logs;
  assert.equal(logs.includes('game.exe'), false);
  assert.equal(logs.includes('/home/alice'), false);
  assert.equal(logs.includes('safeMode'), true);
});
