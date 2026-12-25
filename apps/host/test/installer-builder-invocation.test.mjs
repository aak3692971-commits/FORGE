import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');

const packageText = await readFile(path.join(root, 'package.json'), 'utf8');
const rootPackage = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

test('electron-builder is pinned as a local root dependency', () => {
  assert.equal(rootPackage.devDependencies?.['electron-builder'], '26.0.12');
});
