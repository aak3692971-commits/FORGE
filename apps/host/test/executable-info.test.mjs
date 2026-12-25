import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestExecutableGameName } from '../dist/executable-info.js';

test('EXE product metadata wins over a generic launcher filename', () => {
  assert.equal(
    suggestExecutableGameName({ productName: 'Starfield', fileDescription: 'Starfield Game' }, 'C:\\Games\\launcher.exe'),
    'Starfield'
  );
});

test('generic Unreal shipping executable names fall back to the game install folder', () => {
  assert.equal(
    suggestExecutableGameName({ productName: 'Unreal Engine', originalFilename: 'UnrealGame-Win64-Shipping.exe' }, 'C:\\Games\\Hades\\Binaries\\Win64\\UnrealGame-Win64-Shipping.exe'),
    'Hades'
  );
});

test('build suffixes are removed from version-resource titles', () => {
  assert.equal(
    suggestExecutableGameName({ productName: 'Example Adventure Win64 Shipping' }, 'C:\\Games\\Example.exe'),
    'Example Adventure'
  );
});

test('generic executable metadata does not override a plausible parent folder', () => {
  assert.equal(
    suggestExecutableGameName({ productName: 'Application', fileDescription: 'Unreal Engine' }, 'C:\\Library\\Steam\\steamapps\\common\\Portal 2\\Binaries\\Win64\\Game-Win64-Shipping.exe'),
    'Portal 2'
  );
});
