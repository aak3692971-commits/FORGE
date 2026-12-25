import type { InputEvent } from '@forge/shared';

/** Canonical Xbox 360 (XUSB) report consumed by a driver-backed provider. */
export interface XusbReport {
  buttons: number;
  leftTrigger: number;
  rightTrigger: number;
  thumbLX: number;
  thumbLY: number;
  thumbRX: number;
  thumbRY: number;
}

const BUTTON_MASKS: Readonly<Record<string, number>> = Object.freeze({
  DpadUp: 0x0001,
  DpadDown: 0x0002,
  DpadLeft: 0x0004,
  DpadRight: 0x0008,
  Start: 0x0010,
  Select: 0x0020,
  L3: 0x0040,
  R3: 0x0080,
  L1: 0x0100,
  R1: 0x0200,
  A: 0x1000,
  B: 0x2000,
  X: 0x4000,
  Y: 0x8000
});

export function createNeutralXusbReport(): XusbReport {
  return {
    buttons: 0,
    leftTrigger: 0,
    rightTrigger: 0,
    thumbLX: 0,
    thumbLY: 0,
    thumbRX: 0,
    thumbRY: 0
  };
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) throw new Error('Gamepad axis value must be finite');
  return Math.max(-1, Math.min(1, value));
}

function toSignedAxis(value: number): number {
  const clamped = clampUnit(value);
  return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
}

function toTrigger(value: number): number {
  if (!Number.isFinite(value)) throw new Error('Gamepad trigger value must be finite');
  return Math.round(Math.max(0, Math.min(1, value)) * 255);
}

/**
 * Apply one normalized FORGE event to an XUSB report.
 * InputEvent stick Y uses screen convention (negative = up); XUSB uses positive = up.
 */
export function applyGamepadEvent(current: XusbReport, event: InputEvent): XusbReport {
  const next = { ...current };
  if (event.kind === 'gamepad-button') {
    if (event.code === 'L2' || event.code === 'R2') {
      const value = event.value ?? (event.action === 'down' ? 1 : 0);
      const trigger = toTrigger(value);
      if (event.code === 'L2') next.leftTrigger = event.action === 'up' ? 0 : trigger;
      else next.rightTrigger = event.action === 'up' ? 0 : trigger;
      return next;
    }
    const mask = BUTTON_MASKS[event.code];
    if (mask === undefined) throw new Error(`Unsupported XUSB button: ${event.code}`);
    if (event.action === 'down') next.buttons |= mask;
    else if (event.action === 'up') next.buttons &= ~mask;
    else throw new Error('XUSB button action must be down or up');
    return next;
  }

  if (event.kind === 'gamepad-axis') {
    if (event.action !== 'move') throw new Error('XUSB axis action must be move');
    const value = event.value ?? 0;
    switch (event.code) {
      case 'LeftStickX': next.thumbLX = toSignedAxis(value); break;
      case 'LeftStickY': next.thumbLY = toSignedAxis(-value); break;
      case 'RightStickX': next.thumbRX = toSignedAxis(value); break;
      case 'RightStickY': next.thumbRY = toSignedAxis(-value); break;
      default: throw new Error(`Unsupported XUSB axis: ${event.code}`);
    }
    return next;
  }

  throw new Error(`Virtual gamepad cannot handle ${event.kind}`);
}
