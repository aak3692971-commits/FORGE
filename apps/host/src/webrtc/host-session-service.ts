import type { SessionState } from '@forge/shared';
import { InputDataChannelRouter, type InputDataChannel } from '../input/input-data-channel.js';
import type { InputManager } from '../input/input-manager.js';
import type { SecureMessage } from '../networking/session-security.js';
import type { MediaSink } from '../streaming/types.js';
import type { TrackPublisher } from './media-bridge.js';
import { WebRtcMediaBridge } from './media-bridge.js';
import { WebRtcPeerSession, type IceCandidateInit, type PeerState, type WebRtcTransportAdapter } from './peer-session.js';

export interface HostSessionSignaling {
  sendSession(type: 'sdp.offer' | 'ice.candidate' | 'session.close', sessionId: string, peerId: string, payload: Record<string, unknown>): void;
  markSession(sessionId: string, state: SessionState): boolean | void;
  closeSession(sessionId: string): void;
}

export interface HostSessionCapture {
  start(sink: MediaSink): Promise<void>;
  stop(): void;
  readonly active: boolean;
}

export interface HostTransportHooks {
  onIceCandidate: (candidate: IceCandidateInit) => void;
  onState: (state: PeerState) => void;
  onInputChannel: (channel: InputDataChannel) => void;
}

export interface HostTransport {
  adapter: WebRtcTransportAdapter;
  publisher: TrackPublisher;
}

export interface HostSessionDeps {
  /** Resolved on every use because the signaling client is recreated when the LAN service restarts. */
  signaling: () => HostSessionSignaling | null;
  createTransport: (hooks: HostTransportHooks) => Promise<HostTransport>;
  capture: () => HostSessionCapture;
  input: () => InputManager | null;
  onStateChange?: (state: HostSessionState) => void;
  log?: (event: string, fields?: object) => void;
}

export type HostSessionState = 'idle' | 'negotiating' | 'connected' | 'closed' | 'failed';

interface ActiveSession {
  id: string;
  peerId: string;
  generation: number;
  peer: WebRtcPeerSession;
  bridge: WebRtcMediaBridge;
  router: InputDataChannelRouter | null;
  pendingCandidates: IceCandidateInit[];
  remoteDescriptionSet: boolean;
  captureStarted: boolean;
  receiverJitterMs: number | null;
  receiverPacketsLost: number | null;
  receiverPacketsReceived: number | null;
  lastReceiverReportAt: number;
}

const MAX_PENDING_CANDIDATES = 64;

/**
 * Host-side session lifecycle. A paired receiver opens a session; the host answers with an SDP offer,
 * exchanges ICE, starts capture once the link is up and routes the receiver's input channel into the
 * existing replay-safe InputManager. Only one session is active; a new one replaces the old one.
 */
export class HostSessionService {
  private active: ActiveSession | null = null;
  private generation = 0;
  private state: HostSessionState = 'idle';

  constructor(private readonly deps: HostSessionDeps) {}

  getState(): HostSessionState { return this.state; }
  getActiveSessionId(): string | null { return this.active?.id ?? null; }
  getTelemetry(): {
    sessionState: HostSessionState; sessionId: string | null; rttMs: number | null; videoPacketsSent: number | null; audioPacketsSent: number | null;
    videoBitrateKbps: number | null; audioBitrateKbps: number | null; videoFps: number | null;
    connectionPath: 'direct' | 'relay' | null; candidateLocalType: string | null; candidateRemoteType: string | null; candidateTransport: string | null;
    receiverJitterMs: number | null; receiverPacketsLost: number | null; receiverPacketsReceived: number | null; receiverPacketLossPercent: number | null;
  } {
    const session = this.active;
    const stats = session?.peer.getTransportStats() ?? null;
    const finite = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
    return {
      sessionState: this.state,
      sessionId: session?.id ?? null,
      rttMs: finite(stats?.rttMs),
      videoPacketsSent: finite(stats?.videoSent),
      audioPacketsSent: finite(stats?.audioSent),
      videoBitrateKbps: finite(stats?.videoBitrateKbps),
      audioBitrateKbps: finite(stats?.audioBitrateKbps),
      videoFps: finite(stats?.videoFps),
      connectionPath: stats?.candidatePair?.path ?? null,
      candidateLocalType: stats?.candidatePair?.localType ?? null,
      candidateRemoteType: stats?.candidatePair?.remoteType ?? null,
      candidateTransport: stats?.candidatePair?.transport ?? null,
      receiverJitterMs: finite(session?.receiverJitterMs),
      receiverPacketsLost: finite(session?.receiverPacketsLost),
      receiverPacketsReceived: finite(session?.receiverPacketsReceived),
      receiverPacketLossPercent: packetLossPercent(session?.receiverPacketsLost ?? null, session?.receiverPacketsReceived ?? null)
    };
  }

  async open(peerId: string, sessionId: string): Promise<void> {
    await this.close('replaced');
    const generation = ++this.generation;
    const signaling = this.deps.signaling();
    if (!signaling) { this.deps.log?.('session_open_ignored', { reason: 'signaling_unavailable' }); return; }
    this.setState('negotiating');
    let session: ActiveSession | null = null;
    try {
      const bridge = new WebRtcMediaBridge();
      const holder: { session: ActiveSession | null } = { session: null };
      const transport = await this.deps.createTransport({
        onIceCandidate: candidate => {
          if (generation !== this.generation) return;
          // Log only the candidate type (host, srflx, relay), never the address.
          this.deps.log?.('ice_local_candidate', { sessionId, type: /typ (\w+)/.exec(candidate.candidate)?.[1] ?? '?' });
          try { signaling.sendSession('ice.candidate', sessionId, peerId, { candidate }); }
          catch (error) { this.deps.log?.('ice_send_failed', { error: String(error) }); }
        },
        onState: state => { this.deps.log?.('transport_state', { sessionId, state }); void this.onTransportState(generation, state); },
        onInputChannel: channel => this.bindInput(generation, holder, channel)
      });
      if (generation !== this.generation) { await transport.adapter.close(); return; }
      bridge.attach(transport.publisher);
      const peer = new WebRtcPeerSession(transport.adapter);
      session = { id: sessionId, peerId, generation, peer, bridge, router: null, pendingCandidates: [], remoteDescriptionSet: false, captureStarted: false, receiverJitterMs: null, receiverPacketsLost: null, receiverPacketsReceived: null, lastReceiverReportAt: 0 };
      holder.session = session;
      this.active = session;
      const offer = await peer.createOffer();
      if (generation !== this.generation) return;
      signaling.sendSession('sdp.offer', sessionId, peerId, { type: offer.type, sdp: offer.sdp });
      this.deps.log?.('session_offer_sent', {
        sessionId,
        h264: /H264/i.test(offer.sdp), video: offer.sdp.includes('m=video'), audio: offer.sdp.includes('m=audio'), data: offer.sdp.includes('m=application')
      });
    } catch (error) {
      this.deps.log?.('session_open_failed', { sessionId, error: String(error) });
      if (generation === this.generation) await this.close('failed', 'failed');
    }
  }

  /** Feed signaling messages (answer / ICE) from the receiver. */
  async signal(message: SecureMessage): Promise<void> {
    const session = this.active;
    if (!session || message.sessionId !== session.id || message.from !== session.peerId) return;
    const generation = session.generation;
    try {
      if (message.type === 'sdp.answer') {
        const sdp = message.payload.sdp;
        if (typeof sdp !== 'string') throw new Error('Invalid SDP answer');
        this.deps.log?.('answer_received', { sessionId: session.id, h264: /H264/i.test(sdp), video: sdp.includes('m=video'), audio: sdp.includes('m=audio') });
        await session.peer.acceptAnswer({ type: 'answer', sdp });
        this.deps.log?.('answer_applied', { sessionId: session.id });
        if (generation !== this.generation) return;
        session.remoteDescriptionSet = true;
        for (const candidate of session.pendingCandidates.splice(0)) await session.peer.addIceCandidate(candidate);
      } else if (message.type === 'ice.candidate') {
        const candidate = parseCandidate(message.payload.candidate);
        if (!candidate) throw new Error('Invalid ICE candidate');
        this.deps.log?.('ice_remote_candidate', { sessionId: session.id, type: /typ (\w+)/.exec(candidate.candidate)?.[1] ?? '?', queued: !session.remoteDescriptionSet });
        if (!session.remoteDescriptionSet) {
          if (session.pendingCandidates.length < MAX_PENDING_CANDIDATES) session.pendingCandidates.push(candidate);
          return;
        }
        await session.peer.addIceCandidate(candidate);
      } else if (message.type === 'telemetry.report') {
        const jitter = finiteBounded(message.payload.jitterMs, 0, 60_000);
        const lost = finiteInteger(message.payload.packetsLost, 0, 1_000_000_000);
        const received = finiteInteger(message.payload.packetsReceived, 0, 1_000_000_000);
        const now = Date.now();
        // One signed receiver report per second at most; reject malformed or implausible samples.
        if (jitter === null || lost === null || received === null || now - session.lastReceiverReportAt < 900) return;
        session.lastReceiverReportAt = now;
        session.receiverJitterMs = jitter;
        session.receiverPacketsLost = lost;
        session.receiverPacketsReceived = received;
      } else if (message.type === 'session.close') {
        await this.close('remote_closed');
      }
    } catch (error) {
      this.deps.log?.('session_signal_failed', { type: message.type, error: String(error) });
      if (message.type === 'sdp.answer' && generation === this.generation) await this.close('failed', 'failed');
    }
  }

  /** Session lifecycle changes reported by the signaling layer. */
  async sessionState(state: SessionState, _peerId: string, sessionId: string): Promise<void> {
    if (this.active?.id !== sessionId) return;
    if (state === 'closed' || state === 'disconnected') await this.close(`signaling_${state}`);
  }

  async close(reason = 'closed', final: HostSessionState = 'closed'): Promise<void> {
    const session = this.active;
    ++this.generation;
    this.active = null;
    if (!session) { if (this.state !== 'idle') this.setState(final === 'failed' ? 'failed' : 'idle'); return; }
    this.deps.log?.('session_closing', { sessionId: session.id, reason, ...session.bridge.stats() });
    this.stopDiagnostics();
    try { this.deps.capture().stop(); } catch (error) { this.deps.log?.('capture_stop_failed', { error: String(error) }); }
    session.bridge.close();
    try { await session.router?.detach(); } catch (error) { this.deps.log?.('input_channel_drain_failed', { error: String(error) }); }
    try { await this.deps.input()?.reset(); } catch (error) { this.deps.log?.('input_reset_failed', { error: String(error) }); }
    const signaling = this.deps.signaling();
    try { signaling?.sendSession('session.close', session.id, session.peerId, { reason }); } catch { /* peer may already be gone */ }
    try { signaling?.closeSession(session.id); } catch { /* already closed */ }
    try { await session.peer.close(); } catch (error) { this.deps.log?.('peer_close_failed', { error: String(error) }); }
    this.setState(final);
  }

  private bindInput(generation: number, holder: { session: ActiveSession | null }, channel: InputDataChannel): void {
    const input = this.deps.input();
    if (generation !== this.generation) { channel.close(); return; }
    if (!input) { this.deps.log?.('input_unavailable', { reason: 'no_input_pipeline' }); channel.close(); return; }
    const router = new InputDataChannelRouter(input, (event, fields) => { if (event === 'input_frame_rejected') this.deps.log?.(event, fields); });
    try { router.attach(channel); }
    catch (error) { this.deps.log?.('input_channel_rejected', { error: String(error) }); channel.close(); return; }
    if (holder.session) holder.session.router = router;
    else queueMicrotask(() => { if (holder.session && generation === this.generation) holder.session.router = router; });
  }

  private async onTransportState(generation: number, state: PeerState): Promise<void> {
    const session = this.active;
    if (!session || generation !== this.generation) return;
    const signaling = this.deps.signaling();
    if (state === 'connected') {
      session.peer.markConnected();
      try { signaling?.markSession(session.id, 'connected'); } catch (error) { this.deps.log?.('mark_connected_failed', { error: String(error) }); }
      this.setState('connected');
      if (session.captureStarted) return;
      session.captureStarted = true;
      try {
        this.deps.log?.('session_capture_starting', { sessionId: session.id });
        // If FFmpeg keeps failing the PC ends the session with a clear reason, so the phone can show Retry instead of a frozen picture.
        session.bridge.onFailed = reason => {
          if (generation !== this.generation) return;
          this.deps.log?.('stream_failed', { sessionId: session.id, reason });
          void this.close('stream_failed', 'failed');
        };
        await this.deps.capture().start(session.bridge);
        this.deps.log?.('session_capture_started', { sessionId: session.id });
        this.startDiagnostics(session);
      } catch (error) {
        this.deps.log?.('session_capture_failed', { sessionId: session.id, error: String(error) });
        if (generation === this.generation) await this.close('capture_failed', 'failed');
      }
    } else if (state === 'disconnected' || state === 'closed') {
      await this.close(`transport_${state}`);
    }
  }

  private diagTimer: ReturnType<typeof setInterval> | null = null;

  /** While streaming, logs how many RTP packets the PC has handed to WebRTC (video and audio) every 2 s, for 20 s. */
  private startDiagnostics(session: ActiveSession): void {
    this.stopDiagnostics();
    let ticks = 0;
    this.diagTimer = setInterval(() => {
      if (this.active?.id !== session.id || ++ticks > 10) { this.stopDiagnostics(); return; }
      this.deps.log?.('stream_packets', { sessionId: session.id, ...session.bridge.stats() });
    }, 2_000);
    this.diagTimer.unref?.();
  }

  private stopDiagnostics(): void {
    if (this.diagTimer) { clearInterval(this.diagTimer); this.diagTimer = null; }
  }

  private setState(next: HostSessionState): void {
    if (this.state === next) return;
    this.state = next;
    this.deps.onStateChange?.(next);
  }
}

function parseCandidate(value: unknown): IceCandidateInit | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.candidate !== 'string' || v.candidate.length === 0 || v.candidate.length > 8192) return null;
  // An empty media-section name means "not given": the phone's index is used to find the section instead.
  const sdpMid = typeof v.sdpMid === 'string' && v.sdpMid.length > 0 ? v.sdpMid : null;
  const sdpMLineIndex = typeof v.sdpMLineIndex === 'number' && Number.isInteger(v.sdpMLineIndex) ? v.sdpMLineIndex : null;
  return { candidate: v.candidate, sdpMid, sdpMLineIndex };
}

function finiteBounded(value: unknown, min: number, max: number): number | null { return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null; }
function finiteInteger(value: unknown, min: number, max: number): number | null { return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : null; }
function packetLossPercent(lost: number | null, received: number | null): number | null { if (lost === null || received === null || lost + received <= 0) return null; return Math.round((lost / (lost + received)) * 10_000) / 100; }
