export type CaptureBackend = 'ddagrab' | 'gdigrab';
export type VideoEncoder = 'nvenc' | 'qsv' | 'amf' | 'mf' | 'x264';

export interface VideoQuality {
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
}

export interface StreamingConfig extends VideoQuality {
  ffmpegPath: string;
  capture: CaptureBackend;
  encoder: 'auto' | VideoEncoder;
  audioDevice: string | null;
}

export interface MediaSink {
  video(packet: Buffer): void;
  audio(packet: Buffer): void;
  /** Called once when the PC gives up on the video stream (encoder or capture kept failing). */
  failed?(reason: string): void;
}

export interface StreamStats {
  videoPackets: number;
  audioPackets: number;
  videoBytes: number;
  audioBytes: number;
  restarts: number;
  encoder: VideoEncoder;
  quality: VideoQuality;
  running: boolean;
  startedAt: number | null;
}
