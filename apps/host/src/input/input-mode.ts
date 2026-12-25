import type { MapperDirection } from './key-mapper.js';

/**
 * Keep controller mappings usable when the host lacks a virtual XUSB driver.
 * The stored preference is never modified; this only selects the live output path.
 */
export function resolveEffectiveMapperDirection(
  configured: MapperDirection,
  virtualGamepadAvailable: boolean
): MapperDirection {
  return configured === 'to-controller' && !virtualGamepadAvailable ? 'to-keyboard' : configured;
}
