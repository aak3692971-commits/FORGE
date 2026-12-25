import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const ui = name => readFileSync(new URL(`../src/ui/${name}`, import.meta.url), 'utf8');

test('Remote Play has a live session card bound to host telemetry using textContent only', () => {
  const html = ui('index.html');
  const app = ui('app.js');
  for (const id of ['remote-session-live', 'live-state', 'live-path', 'live-video', 'live-rtt', 'hero-session-text', 'hero-session-dot']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /id="remote-session-live"[^>]*\shidden/);
  for (const field of ['connectionPath', 'candidateTransport', 'videoBitrateKbps', 'videoFps', 'rttMs']) assert.ok(app.includes(`stats.${field}`), field);
  const block = app.slice(app.indexOf('const sessionLabels'), app.indexOf('assign("hw-cpu-model"'));
  assert.ok(block.length > 200 && !/innerHTML/.test(block), 'live card must not use innerHTML');
});

test('live card shows honest placeholders instead of invented values', () => {
  const app = ui('app.js');
  assert.ok(app.includes('"Not reported"'));
  assert.ok(app.includes('"Measuring…"'));
});

test('hero status wraps at narrow widths and the host label is no longer styled as a dot', () => {
  const css = ui('refinement.css');
  assert.match(css, /\.remote-hero-status \{ flex-wrap:wrap/);
  assert.match(css, /\.remote-hero-status>\.hero-host \{[^}]*background:none/);
  assert.match(css, /@media \(max-width: 720px\) \{ \.remote-session-live/);
});
