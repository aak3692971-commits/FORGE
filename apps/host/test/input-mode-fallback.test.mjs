import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveEffectiveMapperDirection } from '../dist/input/input-mode.js';

test('configured controller mode falls back to keyboard only when no virtual gamepad exists', () => {
  assert.equal(resolveEffectiveMapperDirection('to-controller', false), 'to-keyboard');
  assert.equal(resolveEffectiveMapperDirection('to-controller', true), 'to-controller');
});

test('explicit keyboard and off preferences are never overridden', () => {
  assert.equal(resolveEffectiveMapperDirection('to-keyboard', false), 'to-keyboard');
  assert.equal(resolveEffectiveMapperDirection('off', false), 'off');
});
