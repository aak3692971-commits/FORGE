import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTROL_CATALOG, GAMEPAD_AXES, GAMEPAD_BUTTONS, createDefaultLayout, validateControlLayout } from '../../../packages/shared/dist/index.js';

test('default layout is the full controller and is valid', () => {
  const layout = createDefaultLayout('action');
  assert.equal(validateControlLayout(layout), true);
  const ids = layout.controls.map(c => c.id).sort();
  assert.deepEqual(ids, ['a', 'b', 'dpad', 'l1', 'l2', 'l3', 'lstick', 'r1', 'r2', 'r3', 'rstick', 'select', 'start', 'x', 'y']);
});

test('every control sends something the PC virtual controller understands', () => {
  for (const c of CONTROL_CATALOG) {
    if (c.type === 'dpad') continue; // sends DpadUp/Down/Left/Right, checked below
    if (c.type === 'stick') {
      assert.ok(GAMEPAD_AXES.includes(`${c.action}X`) && GAMEPAD_AXES.includes(`${c.action}Y`), `${c.id}: ${c.action}X/Y is not a PC axis`);
    } else {
      assert.ok(GAMEPAD_BUTTONS.includes(c.action), `${c.id}: ${c.action} is not a PC button`);
    }
  }
  for (const dir of ['DpadUp', 'DpadDown', 'DpadLeft', 'DpadRight']) assert.ok(GAMEPAD_BUTTONS.includes(dir));
});

test('default controls do not overlap each other', () => {
  const rects = CONTROL_CATALOG.map(c => ({ id: c.id, l: c.x, t: c.y, r: c.x + c.width, b: c.y + c.height }));
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i], b = rects[j];
    const overlap = a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
    assert.equal(overlap, false, `${a.id} overlaps ${b.id}`);
  }
});

test('default controls stay clear of the top-right Exit button', () => {
  // Exit is ~84dp wide plus 12dp margins on a screen at least 640dp wide: the right 15% of the top 16%.
  for (const c of CONTROL_CATALOG) assert.ok(!(c.x + c.width > 0.85 && c.y < 0.16), `${c.id} sits under Exit`);
});
