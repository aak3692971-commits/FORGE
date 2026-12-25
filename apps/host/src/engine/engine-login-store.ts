import { app, safeStorage } from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { EngineLogin, LoginStore } from './sunshine-manager.js';

/** Keeps the engine login on disk, encrypted with Windows' per-user protection (DPAPI) through Electron. */
export function createLoginStore(): LoginStore {
  const file = () => path.join(app.getPath('userData'), 'engine', 'login.bin');
  return {
    async load() {
      try {
        if (!safeStorage.isEncryptionAvailable()) return null;
        const parsed = JSON.parse(safeStorage.decryptString(await readFile(file()))) as Partial<EngineLogin>;
        return typeof parsed.username === 'string' && typeof parsed.password === 'string' ? { username: parsed.username, password: parsed.password } : null;
      } catch { return null; }
    },
    async save(login) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows could not protect the streaming engine login');
      await mkdir(path.dirname(file()), { recursive: true });
      await writeFile(file(), safeStorage.encryptString(JSON.stringify(login)));
    }
  };
}
