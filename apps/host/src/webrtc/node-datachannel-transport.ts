import { RtpContinuity } from './rtp-continuity.js';
import { midForMlineIndex, mlineIndexForMid } from './sdp-mids.js';
import { INPUT_CHANNEL } from '@forge/shared';
import { normalizeIceConfig, type IceConfig, type IceServer } from '../networking/ice.js';
import { AUDIO_PT, AUDIO_SSRC, H264_FMTP, VIDEO_PT, VIDEO_SSRC, h264Fmtp } from '../streaming/ffmpeg.js';
import type { VideoQuality } from '../streaming/types.js';
import type { InputDataChannel } from '../input/input-data-channel.js';
import type { TrackPublisher } from './media-bridge.js';
import type { IceCandidateInit, PeerState, SessionDescription, WebRtcTransportAdapter, WebRtcTransportStats } from './peer-session.js';
import { SendRateMeter, describeCandidatePair } from './transport-metrics.js';

/* Minimal structural view of the node-datachannel API (0.33.x). Kept local so the host
   compiles and its tests run without the native module being installed. */
export interface NativeTrack { sendMessageBinary(buffer: Buffer): boolean; isOpen(): boolean; close(): void; }
export interface NativeMedia { addSSRC(ssrc: number, name?: string, msid?: string, trackID?: string): void; }
export interface NativeVideo extends NativeMedia { addH264Codec(payloadType: number, profile?: string): void; }
export interface NativeAudio extends NativeMedia { addOpusCodec(payloadType: number, profile?: string): string; }
export interface NativeDataChannel {
  getLabel(): string;
  sendMessage(message: string): boolean;
  isOpen(): boolean;
  close(): void;
  onOpen(cb: () => void): void;
  onClosed(cb: () => void): void;
  onMessage(cb: (message: string | Buffer | ArrayBuffer) => void): void;
}
export interface NativePeerConnection {
  close(): void;
  setLocalDescription(type?: 'offer' | 'answer'): void;
  setRemoteDescription(sdp: string, type: 'offer' | 'answer'): void;
  addRemoteCandidate(candidate: string, mid: string): void;
  createDataChannel(label: string, config?: { unordered?: boolean; maxRetransmits?: number }): NativeDataChannel;
  addTrack(media: NativeVideo | NativeAudio): NativeTrack;
  onLocalDescription(cb: (sdp: string, type: string) => void): void;
  onLocalCandidate(cb: (candidate: string, mid: string) => void): void;
  onStateChange(cb: (state: string) => void): void;
  onDataChannel(cb: (channel: NativeDataChannel) => void): void;
  rtt?(): number;
  bytesSent?(): number;
  /** libdatachannel selected ICE pair; null/undefined until connected. Only types are read from it. */
  getSelectedCandidatePair?(): unknown;
}
export interface NativeModule {
  PeerConnection: new (name: string, config: { iceServers: string[]; iceTransportPolicy?: 'all' | 'relay' }) => NativePeerConnection;
  Video: new (mid: string, direction: 'SendOnly' | 'RecvOnly' | 'SendRecv') => NativeVideo;
  Audio: new (mid: string, direction: 'SendOnly' | 'RecvOnly' | 'SendRecv') => NativeAudio;
}

export interface NodeDataChannelHooks {
  onIceCandidate: (candidate: IceCandidateInit) => void;
  onState: (state: PeerState) => void;
  onInputChannel: (channel: InputDataChannel) => void;
  log?: (event: string, fields?: object) => void;
}

const LOCAL_DESCRIPTION_TIMEOUT_MS = 10_000;

/** Loads the native module lazily so a missing/broken binary disables streaming instead of crashing the host. */
export async function loadNodeDataChannel(importer: (name: string) => Promise<unknown> = name => import(name)): Promise<NativeModule> {
  let loaded: any;
  try { loaded = await importer('node-datachannel'); }
  catch (error) { throw new Error(`Streaming engine unavailable: node-datachannel could not be loaded (${error instanceof Error ? error.message : String(error)})`); }
  const mod = loaded?.PeerConnection ? loaded : loaded?.default;
  if (!mod?.PeerConnection || !mod.Video || !mod.Audio) throw new Error('Streaming engine unavailable: node-datachannel has an unexpected shape');
  return mod as NativeModule;
}

/** libdatachannel wants stun:/turn: URLs as strings; TURN credentials are embedded in the URL. */
export function toNativeIceServers(config: IceConfig): string[] {
  const out: string[] = [];
  for (const server of config.iceServers) {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    for (const url of urls) out.push(toNativeUrl(url, server));
  }
  return out;
}

function toNativeUrl(url: string, server: IceServer): string {
  const match = /^(turns?):(.+)$/i.exec(url);
  if (!match || !server.username || !server.credential) return url;
  return `${match[1]!.toLowerCase()}:${encodeURIComponent(server.username)}:${encodeURIComponent(server.credential)}@${match[2]}`;
}

function mapState(state: string): PeerState {
  switch (state) {
    case 'connecting': return 'connecting';
    case 'connected': return 'connected';
    case 'disconnected':
    case 'failed': return 'disconnected';
    case 'closed': return 'closed';
    default: return 'new';
  }
}

function toText(message: string | Buffer | ArrayBuffer): string {
  if (typeof message === 'string') return message;
  return Buffer.isBuffer(message) ? message.toString('utf8') : Buffer.from(message).toString('utf8');
}

/** Host side of a session: one PeerConnection that sends H.264 + Opus RTP and receives input over a data channel. */
export class NodeDataChannelTransport implements WebRtcTransportAdapter {
  private readonly pc: NativePeerConnection;
  private readonly video: NativeTrack;
  private readonly audio: NativeTrack;
  private readonly waiters: Array<{ type: string; resolve: (d: SessionDescription) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }> = [];
  private closed = false;
  /** Latest local/remote SDP, kept only to translate between ICE mids and m-line indexes. */
  private localSdp: string | null = null;
  private remoteSdp: string | null = null;
  private videoSent = 0;
  private audioSent = 0;
  private sendErrors = 0;
  private readonly videoRtp = new RtpContinuity(90_000);
  private readonly audioRtp = new RtpContinuity(48_000);
  private readonly meter = new SendRateMeter();

  /** `quality` picks the H.264 level in the offer, so 1080p and 1440p are not advertised as 720p. */
  constructor(native: NativeModule, ice: unknown, private readonly hooks: NodeDataChannelHooks, quality?: VideoQuality) {
    const config = normalizeIceConfig(ice);
    this.pc = new native.PeerConnection('forge-host', { iceServers: toNativeIceServers(config), iceTransportPolicy: config.iceTransportPolicy });

    const video = new native.Video('video', 'SendOnly');
    video.addH264Codec(VIDEO_PT, quality ? h264Fmtp(quality) : H264_FMTP);
    video.addSSRC(VIDEO_SSRC, 'forge-video');
    const audio = new native.Audio('audio', 'SendOnly');
    audio.addOpusCodec(AUDIO_PT);
    audio.addSSRC(AUDIO_SSRC, 'forge-audio');
    this.video = this.pc.addTrack(video);
    this.audio = this.pc.addTrack(audio);

    this.pc.onLocalDescription((sdp, type) => { this.localSdp = sdp; this.settle(type.toLowerCase(), sdp); });
    this.pc.onLocalCandidate((candidate, mid) => { if (!this.closed) hooks.onIceCandidate({ candidate, sdpMid: mid, sdpMLineIndex: mlineIndexForMid(this.localSdp, mid) }); });
    this.pc.onStateChange(state => { if (!this.closed || state === 'closed') hooks.onState(mapState(state)); });
    this.pc.onDataChannel(channel => this.offerInputChannel(channel));
    // The host owns the channel so the receiver never has to create one before the offer.
    this.offerInputChannel(this.pc.createDataChannel(INPUT_CHANNEL));
  }

  readonly publisher: TrackPublisher = {
    publishVideo: packet => { if (this.send(this.video, this.videoRtp, packet)) { this.videoSent++; this.meter.recordVideo(packet); } },
    publishAudio: packet => { if (this.send(this.audio, this.audioRtp, packet)) { this.audioSent++; this.meter.recordAudio(packet); } },
    close: () => {}
  };

  private send(track: NativeTrack, rtp: RtpContinuity, packet: Buffer): boolean {
    if (this.closed) return false;
    try { return track.isOpen() && track.sendMessageBinary(rtp.apply(packet)); }
    catch (error) {
      // This runs inside a socket event: an escaped error would put a crash box on screen for every packet.
      if (this.sendErrors++ === 0) this.hooks.log?.('track_send_failed', { error: String(error) });
      return false;
    }
  }

  stats(): WebRtcTransportStats & { videoSent: number; audioSent: number; rttMs: number | null } {
    const rtt = this.pc.rtt?.();
    let candidatePair = null;
    try { candidatePair = describeCandidatePair(this.pc.getSelectedCandidatePair?.()); } catch { /* not connected or unsupported */ }
    return {
      videoSent: this.videoSent,
      audioSent: this.audioSent,
      rttMs: typeof rtt === 'number' && Number.isFinite(rtt) && rtt >= 0 ? rtt : null,
      ...this.meter.snapshot(),
      candidatePair
    };
  }

  async createOffer(): Promise<SessionDescription> {
    const pending = this.waitForDescription('offer');
    this.pc.setLocalDescription('offer');
    return pending;
  }

  async createAnswer(): Promise<SessionDescription> {
    // libdatachannel generates the answer on its own once the remote offer is applied.
    return this.waitForDescription('answer');
  }

  async setLocalDescription(): Promise<void> { /* applied natively by setLocalDescription(type) / auto negotiation */ }

  async setRemoteDescription(description: SessionDescription): Promise<void> {
    if (description.type === 'rollback') throw new Error('Rollback is not supported');
    this.remoteSdp = description.sdp;
    this.pc.setRemoteDescription(description.sdp, description.type);
  }

  async addIceCandidate(candidate: IceCandidateInit): Promise<void> {
    // Prefer the mid; if the phone only sent an m-line index, look the mid up in the answer it sent us.
    const mid = candidate.sdpMid || midForMlineIndex(this.remoteSdp, candidate.sdpMLineIndex) || '0';
    this.pc.addRemoteCandidate(candidate.candidate, mid);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(new Error('Transport closed')); }
    for (const track of [this.video, this.audio]) { try { track.close(); } catch { /* already closed */ } }
    try { this.pc.close(); } catch { /* already closed */ }
  }

  private waitForDescription(type: string): Promise<SessionDescription> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex(w => w.timer === timer);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error(`Timed out waiting for the local ${type}`));
      }, LOCAL_DESCRIPTION_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
      this.waiters.push({ type, resolve: d => resolve(d), reject, timer });
    });
  }

  private settle(type: string, sdp: string): void {
    const index = this.waiters.findIndex(w => w.type === type);
    if (index < 0) return;
    const [waiter] = this.waiters.splice(index, 1);
    clearTimeout(waiter!.timer);
    waiter!.resolve({ type: type as 'offer' | 'answer', sdp });
  }

  private offerInputChannel(channel: NativeDataChannel): void {
    if (channel.getLabel() !== INPUT_CHANNEL) {
      this.hooks.log?.('unexpected_data_channel_rejected', { label: channel.getLabel() });
      try { channel.close(); } catch { /* ignore */ }
      return;
    }
    const handlers: Array<(data: string) => void> = [];
    const closeHandlers: Array<() => void> = [];
    channel.onMessage(message => { const text = toText(message); for (const handler of handlers) handler(text); });
    channel.onClosed(() => { for (const handler of closeHandlers) handler(); });
    this.hooks.onInputChannel({
      label: channel.getLabel(),
      send: data => { if (channel.isOpen()) channel.sendMessage(data); },
      onMessage: handler => { handlers.push(handler); },
      onClosed: handler => { closeHandlers.push(handler); },
      close: () => { try { channel.close(); } catch { /* ignore */ } }
    });
  }
}
