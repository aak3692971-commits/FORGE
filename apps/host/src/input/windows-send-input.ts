import { createRequire } from 'node:module';
import type { InputEvent } from '@forge/shared';
import type { InputSink } from './input-manager.js';

type NativeKeyboardInput = {
  wVk: number;
  wScan: number;
  dwFlags: number;
  time: number;
  dwExtraInfo: number;
};

type NativeMouseInput = {
  dx: number;
  dy: number;
  mouseData: number;
  dwFlags: number;
  time: number;
  dwExtraInfo: number;
};

export type NativeInputRecord =
  | { type: 1; u: { ki: NativeKeyboardInput } }
  | { type: 0; u: { mi: NativeMouseInput } };

export interface WindowsInputApi {
  sendInputs(inputs: NativeInputRecord[]): number;
  mapVirtualKey(virtualKey: number): number;
  getSystemMetric(index: number): number;
  inputSize: number;
}

type KoffiLibrary = {
  func(definition: string): (...args: unknown[]) => unknown;
};

type KoffiBindings = {
  load(path: string): KoffiLibrary;
  struct(name: string, fields: Record<string, unknown>): unknown;
  union(name: string, fields: Record<string, unknown>): unknown;
  sizeof(type: unknown): number;
};

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_SCANCODE = 0x0008;
const MOUSEEVENTF_MOVE = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_XDOWN = 0x0080;
const MOUSEEVENTF_XUP = 0x0100;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_VIRTUALDESK = 0x4000;
const MOUSEEVENTF_ABSOLUTE = 0x8000;
const MAPVK_VK_TO_VSC_EX = 4;
const WHEEL_DELTA = 120;

const SYSTEM_METRIC_VIRTUAL_SCREEN_WIDTH = 78;
const SYSTEM_METRIC_VIRTUAL_SCREEN_HEIGHT = 79;

const VIRTUAL_KEYS: Readonly<Record<string, number>> = Object.freeze({
  Backspace: 0x08,
  Tab: 0x09,
  Enter: 0x0d,
  ShiftLeft: 0xa0,
  ShiftRight: 0xa1,
  ControlLeft: 0xa2,
  ControlRight: 0xa3,
  AltLeft: 0xa4,
  AltRight: 0xa5,
  MetaLeft: 0x5b,
  MetaRight: 0x5c,
  Pause: 0x13,
  CapsLock: 0x14,
  Escape: 0x1b,
  Space: 0x20,
  PageUp: 0x21,
  PageDown: 0x22,
  End: 0x23,
  Home: 0x24,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  PrintScreen: 0x2c,
  Insert: 0x2d,
  Delete: 0x2e,
  Digit0: 0x30,
  Digit1: 0x31,
  Digit2: 0x32,
  Digit3: 0x33,
  Digit4: 0x34,
  Digit5: 0x35,
  Digit6: 0x36,
  Digit7: 0x37,
  Digit8: 0x38,
  Digit9: 0x39,
  Numpad0: 0x60,
  Numpad1: 0x61,
  Numpad2: 0x62,
  Numpad3: 0x63,
  Numpad4: 0x64,
  Numpad5: 0x65,
  Numpad6: 0x66,
  Numpad7: 0x67,
  Numpad8: 0x68,
  Numpad9: 0x69,
  NumpadMultiply: 0x6a,
  NumpadAdd: 0x6b,
  NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e,
  NumpadDivide: 0x6f,
  NumLock: 0x90,
  ScrollLock: 0x91,
  Semicolon: 0xba,
  Equal: 0xbb,
  Comma: 0xbc,
  Minus: 0xbd,
  Period: 0xbe,
  Slash: 0xbf,
  Backquote: 0xc0,
  BracketLeft: 0xdb,
  Backslash: 0xdc,
  BracketRight: 0xdd,
  Quote: 0xde,
  IntlBackslash: 0xe2,
  ContextMenu: 0x5d
});

function virtualKeyForCode(code: string): number | null {
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(code)) return 0x70 + Number(code.slice(1)) - 1;
  return VIRTUAL_KEYS[code] ?? null;
}

function requireKoffi(): KoffiBindings {
  const require = createRequire(import.meta.url);
  return require('koffi') as KoffiBindings;
}

/** Create a real user32.dll adapter. Loaded lazily so non-Windows builds remain usable. */
function createWin32Api(): WindowsInputApi {
  const koffi = requireKoffi();
  const mouseInput = koffi.struct('FORGE_MOUSEINPUT', {
    dx: 'int32_t',
    dy: 'int32_t',
    mouseData: 'uint32_t',
    dwFlags: 'uint32_t',
    time: 'uint32_t',
    dwExtraInfo: 'uintptr_t'
  });
  const keyboardInput = koffi.struct('FORGE_KEYBDINPUT', {
    wVk: 'uint16_t',
    wScan: 'uint16_t',
    dwFlags: 'uint32_t',
    time: 'uint32_t',
    dwExtraInfo: 'uintptr_t'
  });
  const hardwareInput = koffi.struct('FORGE_HARDWAREINPUT', {
    uMsg: 'uint32_t',
    wParamL: 'uint16_t',
    wParamH: 'uint16_t'
  });
  const inputUnion = koffi.union('FORGE_INPUT_UNION', {
    mi: mouseInput,
    ki: keyboardInput,
    hi: hardwareInput
  });
  const inputType = koffi.struct('FORGE_INPUT', {
    type: 'uint32_t',
    u: inputUnion
  });
  const user32 = koffi.load('user32.dll');
  const sendInput = user32.func(
    'unsigned int __stdcall SendInput(unsigned int cInputs, FORGE_INPUT *pInputs, int cbSize)'
  );
  const mapVirtualKey = user32.func(
    'unsigned int __stdcall MapVirtualKeyW(unsigned int uCode, unsigned int uMapType)'
  );
  const getSystemMetrics = user32.func(
    'int __stdcall GetSystemMetrics(int nIndex)'
  );

  return {
    sendInputs: inputs => Number(sendInput(inputs.length, inputs, koffi.sizeof(inputType))),
    mapVirtualKey: virtualKey => Number(mapVirtualKey(virtualKey, MAPVK_VK_TO_VSC_EX)),
    getSystemMetric: index => Number(getSystemMetrics(index)),
    inputSize: koffi.sizeof(inputType)
  };
}

function keyboardRecord(event: InputEvent, api: WindowsInputApi): NativeInputRecord {
  const virtualKey = virtualKeyForCode(event.code);
  if (virtualKey === null) throw new Error(`Unsupported Windows keyboard code: ${event.code}`);
  if (event.action !== 'down' && event.action !== 'up') throw new Error('Keyboard input must be down or up');

  const mapped = api.mapVirtualKey(virtualKey);
  const scanCode = mapped & 0xff;
  if (!scanCode) throw new Error(`Windows could not map keyboard code: ${event.code}`);
  const extended = (mapped & 0xff00) === 0xe000 || (mapped & 0xff00) === 0xe100;
  const flags = KEYEVENTF_SCANCODE
    | (extended ? KEYEVENTF_EXTENDEDKEY : 0)
    | (event.action === 'up' ? KEYEVENTF_KEYUP : 0);

  return {
    type: INPUT_KEYBOARD,
    u: { ki: { wVk: 0, wScan: scanCode, dwFlags: flags, time: 0, dwExtraInfo: 0 } }
  };
}

function mouseButtonRecord(event: InputEvent): NativeInputRecord | null {
  if (event.action !== 'down' && event.action !== 'up') {
    throw new Error('Mouse button input must be down or up');
  }
  const down = event.action === 'down';
  const flags: Record<string, number> = {
    MouseLeft: down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP,
    MouseRight: down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP,
    MouseMiddle: down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP,
    MouseBack: down ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP,
    MouseForward: down ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP
  };
  if (event.code === 'MouseWheelUp' || event.code === 'MouseWheelDown') {
    if (!down) return null;
    return {
      type: INPUT_MOUSE,
      u: { mi: { dx: 0, dy: 0, mouseData: event.code === 'MouseWheelUp' ? WHEEL_DELTA : -WHEEL_DELTA, dwFlags: MOUSEEVENTF_WHEEL, time: 0, dwExtraInfo: 0 } }
    };
  }
  const dwFlags = flags[event.code];
  if (!dwFlags) throw new Error(`Unsupported Windows mouse button: ${event.code}`);
  const mouseData = event.code === 'MouseBack' ? 1 : event.code === 'MouseForward' ? 2 : 0;
  return {
    type: INPUT_MOUSE,
    u: { mi: { dx: 0, dy: 0, mouseData, dwFlags, time: 0, dwExtraInfo: 0 } }
  };
}

function mouseMoveRecord(event: InputEvent, api: WindowsInputApi): NativeInputRecord {
  if (event.action !== 'move' || event.x === undefined || event.y === undefined) {
    throw new Error('Mouse movement requires action=move and normalized x/y coordinates');
  }
  const width = api.getSystemMetric(SYSTEM_METRIC_VIRTUAL_SCREEN_WIDTH);
  const height = api.getSystemMetric(SYSTEM_METRIC_VIRTUAL_SCREEN_HEIGHT);
  if (width <= 0 || height <= 0) throw new Error('Windows did not report a valid virtual desktop size');
  const x = Math.round(Math.max(0, Math.min(1, event.x)) * 65535);
  const y = Math.round(Math.max(0, Math.min(1, event.y)) * 65535);
  return {
    type: INPUT_MOUSE,
    u: { mi: { dx: x, dy: y, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, time: 0, dwExtraInfo: 0 } }
  };
}

function toNativeRecord(event: InputEvent, api: WindowsInputApi): NativeInputRecord | null {
  if (event.kind === 'key') return keyboardRecord(event, api);
  if (event.kind === 'mouse-button') return mouseButtonRecord(event);
  if (event.kind === 'mouse-move') return mouseMoveRecord(event, api);
  throw new Error(`Windows keyboard/mouse sink cannot handle ${event.kind}`);
}

/**
 * Windows keyboard and mouse sink implemented directly with Koffi + user32!SendInput.
 * It tracks pressed controls and releases them on session teardown or app shutdown.
 */
export class WindowsInputSink implements InputSink {
  private readonly api: WindowsInputApi | null;
  private readonly platform: NodeJS.Platform;
  private readonly pressed = new Map<string, InputEvent>();
  private readonly loadError: string | null;

  constructor(options: { platform?: NodeJS.Platform; api?: WindowsInputApi } = {}) {
    this.platform = options.platform ?? process.platform;
    if (options.api) {
      this.api = options.api;
      this.loadError = null;
    } else if (this.platform !== 'win32') {
      this.api = null;
      this.loadError = 'Windows input is available only on Windows';
    } else {
      try {
        this.api = createWin32Api();
        this.loadError = null;
      } catch (error) {
        this.api = null;
        this.loadError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  get available(): boolean {
    return this.platform === 'win32' && this.api !== null;
  }

  get unavailableReason(): string | null {
    return this.available ? null : this.loadError;
  }

  async send(event: InputEvent): Promise<void> {
    const api = this.requireApi();
    const record = toNativeRecord(event, api);
    if (!record) return;
    this.sendNative([record]);

    const key = `${event.kind}:${event.code}`;
    if (event.action === 'down' && (event.kind === 'key' || event.kind === 'mouse-button')) {
      this.pressed.set(key, event);
    } else if (event.action === 'up') {
      this.pressed.delete(key);
    }
  }

  async releaseAll(): Promise<void> {
    if (this.platform !== 'win32' || this.pressed.size === 0) {
      this.pressed.clear();
      return;
    }
    const api = this.requireApi();
    const releaseRecords = [...this.pressed.values()].map(event =>
      toNativeRecord({ ...event, action: 'up' }, api)
    ).filter((record): record is NativeInputRecord => record !== null);
    if (releaseRecords.length) this.sendNative(releaseRecords);
    this.pressed.clear();
  }

  private requireApi(): WindowsInputApi {
    if (this.platform !== 'win32') throw new Error('WindowsInputSink requires Windows');
    if (!this.api) throw new Error(`Windows SendInput is unavailable: ${this.loadError ?? 'Koffi could not be loaded'}`);
    return this.api;
  }

  private sendNative(records: NativeInputRecord[]): void {
    const api = this.requireApi();
    const inserted = api.sendInputs(records);
    if (inserted !== records.length) {
      throw new Error(
        `Windows SendInput inserted ${inserted}/${records.length} events. Check desktop integrity level (UIPI), permissions, and the target application's input policy.`
      );
    }
  }
}

/** Exposed for deterministic unit tests; it does not call Windows APIs. */
export const windowsInputConstants = Object.freeze({
  INPUT_MOUSE,
  INPUT_KEYBOARD,
  KEYEVENTF_EXTENDEDKEY,
  KEYEVENTF_KEYUP,
  KEYEVENTF_SCANCODE,
  MOUSEEVENTF_MOVE,
  MOUSEEVENTF_ABSOLUTE,
  MOUSEEVENTF_VIRTUALDESK,
  MOUSEEVENTF_WHEEL,
  MAPVK_VK_TO_VSC_EX,
  SYSTEM_METRIC_VIRTUAL_SCREEN_WIDTH,
  SYSTEM_METRIC_VIRTUAL_SCREEN_HEIGHT
});
