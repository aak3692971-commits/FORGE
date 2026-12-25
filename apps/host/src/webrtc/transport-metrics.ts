/* Sender-side measurements for the host WebRTC transport. Everything here is measured from what the
   host actually handed to the native peer connection; nothing is estimated or defaulted. */

export interface SendRates {
  /** Average video send rate over the recent window, or null until enough data exists. */
  videoBitrateKbps: number | null;
  audioBitrateKbps: number | null;
  /** Video frames per second over the recent window, counted from RTP marker bits. */
  videoFps: number | null;
}

interface Bucket { start: number; videoBytes: number; audioBytes: number; frames: number; }

export interface SendRateMeterOptions {
  windowMs?: number;
  bucketMs?: number;
  /** Minimum observation time before a rate is reported (avoids misleading first-second values). */
  warmupMs?: number;
  now?: () => number;
}

/** True when the RTP header says this packet closes a video frame (version 2, marker bit set). */
export function isRtpFrameEnd(packet: { length: number; [index: number]: number }): boolean {
  return packet.length >= 12 && (packet[0]! >> 6) === 2 && (packet[1]! & 0x80) !== 0;
}

/** Sliding-window send meter using fixed time buckets, so memory stays bounded at any packet rate. */
export class SendRateMeter {
  private readonly windowMs: number;
  private readonly bucketMs: number;
  private readonly warmupMs: number;
  private readonly now: () => number;
  private buckets: Bucket[] = [];
  private firstSampleAt: number | null = null;

  constructor(options: SendRateMeterOptions = {}) {
    this.windowMs = options.windowMs ?? 2000;
    this.bucketMs = options.bucketMs ?? 250;
    this.warmupMs = options.warmupMs ?? 1000;
    this.now = options.now ?? (() => Date.now());
  }

  recordVideo(packet: { length: number; [index: number]: number }): void {
    const bucket = this.bucketFor();
    bucket.videoBytes += packet.length;
    if (isRtpFrameEnd(packet)) bucket.frames++;
  }

  recordAudio(packet: { length: number }): void {
    this.bucketFor().audioBytes += packet.length;
  }

  snapshot(): SendRates {
    const now = this.now();
    this.prune(now);
    if (this.firstSampleAt === null) return { videoBitrateKbps: null, audioBitrateKbps: null, videoFps: null };
    const observed = Math.min(this.windowMs, now - this.firstSampleAt);
    if (observed < this.warmupMs) return { videoBitrateKbps: null, audioBitrateKbps: null, videoFps: null };
    let video = 0; let audio = 0; let frames = 0;
    for (const bucket of this.buckets) { video += bucket.videoBytes; audio += bucket.audioBytes; frames += bucket.frames; }
    const seconds = observed / 1000;
    return {
      videoBitrateKbps: Math.round((video * 8) / seconds / 1000),
      audioBitrateKbps: Math.round((audio * 8) / seconds / 1000),
      videoFps: Math.round((frames / seconds) * 10) / 10
    };
  }

  reset(): void { this.buckets = []; this.firstSampleAt = null; }

  private bucketFor(): Bucket {
    const now = this.now();
    if (this.firstSampleAt === null) this.firstSampleAt = now;
    this.prune(now);
    const last = this.buckets[this.buckets.length - 1];
    if (last && now - last.start < this.bucketMs) return last;
    const created: Bucket = { start: now, videoBytes: 0, audioBytes: 0, frames: 0 };
    this.buckets.push(created);
    return created;
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    while (this.buckets.length && this.buckets[0]!.start + this.bucketMs <= cutoff) this.buckets.shift();
  }
}

export type CandidateType = 'host' | 'srflx' | 'prflx' | 'relay';
export type CandidateTransport = 'udp' | 'tcp' | 'tls';
export type ConnectionPath = 'direct' | 'relay';

export interface CandidatePairInfo {
  localType: CandidateType;
  remoteType: CandidateType;
  transport: CandidateTransport | null;
  path: ConnectionPath;
}

const CANDIDATE_TYPES: readonly string[] = ['host', 'srflx', 'prflx', 'relay'];
const TRANSPORTS: readonly string[] = ['udp', 'tcp', 'tls'];

function candidateType(raw: unknown): CandidateType | null {
  const value = typeof (raw as { type?: unknown } | null)?.type === 'string' ? (raw as { type: string }).type.toLowerCase() : '';
  return CANDIDATE_TYPES.includes(value) ? value as CandidateType : null;
}

/**
 * Reduces the native selected-candidate-pair object to non-identifying diagnostics. IP addresses and
 * ports are deliberately dropped, so telemetry and logs cannot leak the user's or the peer's network.
 * Returns null for anything unrecognised rather than guessing.
 */
export function describeCandidatePair(raw: unknown): CandidatePairInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const pair = raw as { local?: unknown; remote?: unknown };
  const localType = candidateType(pair.local);
  const remoteType = candidateType(pair.remote);
  if (!localType || !remoteType) return null;
  const rawTransport = (pair.local as { transportType?: unknown }).transportType;
  const transport = typeof rawTransport === 'string' && TRANSPORTS.includes(rawTransport.toLowerCase()) ? rawTransport.toLowerCase() as CandidateTransport : null;
  return { localType, remoteType, transport, path: localType === 'relay' || remoteType === 'relay' ? 'relay' : 'direct' };
}
