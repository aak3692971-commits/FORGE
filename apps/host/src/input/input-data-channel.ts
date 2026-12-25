import { decodeInputFrame, encodeInputFrame, INPUT_CHANNEL } from '@forge/shared';
import type { InputEvent } from '@forge/shared';
import type { InputManager } from './input-manager.js';

export interface InputDataChannel {
  label: string;
  send(data: string): void;
  onMessage(handler: (data: string) => void): void;
  onClosed?(handler: () => void): void;
  close(): void;
}

/** Binds a WebRTC ordered data channel to the existing replay-safe InputManager. */
export class InputDataChannelRouter {
  private channel: InputDataChannel | null = null;
  private messageQueue: Promise<void> = Promise.resolve();

  constructor(private readonly input: InputManager, private readonly log: (event: string, fields?: object) => void = () => {}) {}

  attach(channel: InputDataChannel): void {
    if (channel.label !== INPUT_CHANNEL) throw new Error('Unexpected input data channel');
    if (this.channel === channel) return;
    // Detach the previous transport immediately. Already accepted messages remain queued
    // and are drained before the next session can reset or reuse the InputManager.
    void this.detach();
    this.channel = channel;
    channel.onMessage(data => {
      // Ignore callbacks delivered by a stale/replaced data channel.
      if (this.channel !== channel) return;
      this.enqueue(data);
    });
    channel.onClosed?.(() => {
      if (this.channel !== channel) return;
      this.channel = null;
      this.enqueueReset('input_channel_closed');
    });
  }

  private enqueue(data: string): void {
    const next = this.messageQueue.then(() => this.handle(data));
    this.messageQueue = next.then(() => undefined, error => {
      this.safeLog('input_frame_failed', { reason: error instanceof Error ? error.message : String(error) });
    });
  }

  private enqueueReset(reason: string): void {
    const next = this.messageQueue.then(async () => {
      await this.input.reset();
      this.safeLog('input_state_reset', { reason });
    });
    this.messageQueue = next.then(() => undefined, error => {
      this.safeLog('input_reset_failed', { reason, error: error instanceof Error ? error.message : String(error) });
    });
  }

  private safeLog(event: string, fields?: object): void {
    try { this.log(event, fields); } catch { /* diagnostics must not break input delivery */ }
  }

  async handle(data: string): Promise<boolean> {
    const event = decodeInputFrame(data);
    if (!event) { this.safeLog('input_frame_rejected'); return false; }
    try {
      const accepted = await this.input.handle(event);
      this.safeLog(accepted ? 'input_frame_accepted' : 'input_frame_replayed', { sequence: event.sequence });
      return accepted;
    } catch (error) {
      // Native output failures (e.g. missing Koffi/driver or blocked SendInput) must not
      // become unhandled promise rejections on the WebRTC data-channel callback.
      this.safeLog('input_frame_failed', {
        sequence: event.sequence,
        reason: error instanceof Error ? error.message : String(error)
      });
      return false;
    }
  }

  send(event: InputEvent): void {
    if (!this.channel) return;
    this.channel.send(encodeInputFrame(event));
  }

  /** Stop accepting new frames, close the channel, and wait for accepted frames to drain. */
  async detach(): Promise<void> {
    const channel = this.channel;
    this.channel = null;
    try { channel?.close(); } catch (error) {
      this.safeLog('input_channel_close_failed', { reason: error instanceof Error ? error.message : String(error) });
    }
    await this.messageQueue;
  }
}
