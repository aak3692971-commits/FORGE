import { createRequire } from 'node:module';
import type { VirtualGamepadProvider } from './virtual-gamepad.js';
import type { XusbReport } from './gamepad-report.js';

/**
 * Versioned boundary between FORGE's canonical XUSB report and a driver-specific
 * native bridge. The bridge is deliberately injected so it can be mocked and so
 * FORGE does not ship an unapproved driver or native binary.
 */
export const FORGE_GAMEPAD_BRIDGE_API_VERSION = 1 as const;
export const DEFAULT_FORGE_GAMEPAD_NATIVE_MODULE = '@forge/virtual-gamepad-native';

export interface NativeXusbDevice {
  updateXusbReport(report: Readonly<XusbReport>): Promise<void> | void;
  releaseAll(): Promise<void> | void;
}

export interface NativeGamepadBridge {
  readonly apiVersion: number;
  openXusbDevice(): NativeXusbDevice;
}

export interface ProviderLoaderOptions {
  platform?: NodeJS.Platform;
  moduleName?: string;
  /** Test seam. The function should return the native bridge module export. */
  loadModule?: (moduleName: string) => unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNativeGamepadBridge(value: unknown): value is NativeGamepadBridge {
  if (!isRecord(value) || value.apiVersion !== FORGE_GAMEPAD_BRIDGE_API_VERSION) return false;
  return typeof value.openXusbDevice === 'function';
}

function isNativeXusbDevice(value: unknown): value is NativeXusbDevice {
  return isRecord(value)
    && typeof value.updateXusbReport === 'function'
    && typeof value.releaseAll === 'function';
}

function validateReport(report: XusbReport): void {
  const fields: Array<[keyof XusbReport, number, number]> = [
    ['buttons', 0, 0xffff],
    ['leftTrigger', 0, 0xff],
    ['rightTrigger', 0, 0xff],
    ['thumbLX', -0x8000, 0x7fff],
    ['thumbLY', -0x8000, 0x7fff],
    ['thumbRX', -0x8000, 0x7fff],
    ['thumbRY', -0x8000, 0x7fff]
  ];

  for (const [field, min, max] of fields) {
    const value = report[field];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`Invalid XUSB report field ${field}: expected an integer in ${min}..${max}`);
    }
  }
}

/** Thin provider adapter that owns no driver installation or signing behavior. */
export class ForgeGamepadProviderAdapter implements VirtualGamepadProvider {
  constructor(private readonly device: NativeXusbDevice) {
    if (!isNativeXusbDevice(device)) {
      throw new Error('Native gamepad bridge did not provide updateXusbReport and releaseAll');
    }
  }

  update(report: XusbReport): Promise<void> | void {
    validateReport(report);
    // Pass a fresh immutable snapshot across the native boundary. The host sink
    // continues to own its mutable in-memory report state.
    const snapshot = Object.freeze({ ...report });
    return this.device.updateXusbReport(snapshot);
  }

  releaseAll(): Promise<void> | void {
    return this.device.releaseAll();
  }
}

/**
 * Load a separately installed native bridge on Windows only. The default module
 * is intentionally absent until a signed, supportable driver has been approved.
 */
export function loadForgeGamepadProvider(options: ProviderLoaderOptions = {}): VirtualGamepadProvider | null {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return null;

  const moduleName = options.moduleName
    ?? process.env.FORGE_GAMEPAD_NATIVE_MODULE
    ?? DEFAULT_FORGE_GAMEPAD_NATIVE_MODULE;

  try {
    const loadModule = options.loadModule ?? ((name: string) => {
      const require = createRequire(import.meta.url);
      return require(name) as unknown;
    });
    const loaded = loadModule(moduleName);
    const bridge = isRecord(loaded) && 'default' in loaded ? loaded.default : loaded;
    if (!isNativeGamepadBridge(bridge)) return null;

    const device = bridge.openXusbDevice();
    if (!isNativeXusbDevice(device)) return null;
    return new ForgeGamepadProviderAdapter(device);
  } catch {
    // Driver absence, an unsupported OS, an unloaded bridge or failed device
    // acquisition all fail closed and preserve the existing keyboard fallback.
    return null;
  }
}
