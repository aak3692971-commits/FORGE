import { loadForgeGamepadProvider } from './forge-gamepad-provider.js';
import type { InputEvent } from '@forge/shared';
import type { InputSink } from './input-manager.js';
import { applyGamepadEvent, createNeutralXusbReport, type XusbReport } from './gamepad-report.js';

/** Driver-backed gamepad provider contract. The provider owns driver/session lifetime. */
export interface VirtualGamepadProvider {
  update(report: XusbReport): Promise<void> | void;
  releaseAll(): Promise<void> | void;
}

function loadProvider(platform: NodeJS.Platform): VirtualGamepadProvider | null {
  return loadForgeGamepadProvider({ platform });
}

export class VirtualGamepadSink implements InputSink {
  private readonly provider: VirtualGamepadProvider | null;
  private report: XusbReport = createNeutralXusbReport();
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(options: { platform?: NodeJS.Platform; provider?: VirtualGamepadProvider | null } = {}) {
    const platform = options.platform ?? process.platform;
    this.provider = options.provider !== undefined
      ? (platform === 'win32' ? options.provider : null)
      : platform === 'win32' ? loadProvider(platform) : null;
  }

  get available(): boolean {
    return this.provider !== null;
  }

  get unavailableReason(): string | null {
    return this.available ? null : 'No supported signed virtual-gamepad provider is installed';
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation, operation);
    this.operationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  send(event: InputEvent): Promise<void> {
    return this.serialize(async () => {
      if (!this.provider) {
        throw new Error('Virtual gamepad is unavailable. A supported Windows virtual-gamepad provider and driver are required.');
      }
      const next = applyGamepadEvent(this.report, event);
      await this.provider.update(next);
      this.report = next;
    });
  }

  releaseAll(): Promise<void> {
    return this.serialize(async () => {
      const neutral = createNeutralXusbReport();
      this.report = neutral;
      if (!this.provider) return;

      const errors: unknown[] = [];
      try { await this.provider.update(neutral); } catch (error) { errors.push(error); }
      // Always ask the driver to release even if publishing the neutral report failed.
      try { await this.provider.releaseAll(); } catch (error) { errors.push(error); }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, 'Virtual gamepad release failed');
    });
  }
}

/** Routes key/mouse events to SendInput and normalized gamepad reports to the driver provider. */
export class CompositeInputSink implements InputSink {
  constructor(
    private readonly keyboard: InputSink | null,
    private readonly gamepad: InputSink | null
  ) {}

  async send(event: InputEvent): Promise<void> {
    if (event.kind === 'gamepad-button' || event.kind === 'gamepad-axis') {
      if (!this.gamepad) {
        throw new Error('This input needs a virtual controller, but no supported gamepad driver is installed.');
      }
      await this.gamepad.send(event);
      return;
    }
    if (!this.keyboard) throw new Error('Keyboard/mouse input sink is not available');
    await this.keyboard.send(event);
  }

  async releaseAll(): Promise<void> {
    const errors: unknown[] = [];
    // Teardown is best-effort across both devices: one failing sink must not leave the other held.
    try { await this.keyboard?.releaseAll(); } catch (error) { errors.push(error); }
    try { await this.gamepad?.releaseAll(); } catch (error) { errors.push(error); }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Composite input release failed');
  }
}
