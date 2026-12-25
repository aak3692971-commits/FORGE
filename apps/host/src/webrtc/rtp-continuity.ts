/**
 * Keeps one unbroken RTP stream toward the phone. FFmpeg picks new random sequence numbers and timestamps
 * every time it restarts (game closed, encoder or capture fallback, quality change), and SRTP refuses numbers
 * that go backwards ("SRTP protect error"). Packets from the first FFmpeg run pass through untouched.
 */
const MAX_GAP = 100;

export class RtpContinuity {
  private lastSeq: number | null = null;
  private lastTs = 0;
  private lastAt = 0;
  private seqOffset = 0;
  private tsOffset = 0;

  constructor(private readonly clockRate: number, private readonly now: () => number = Date.now) {}

  /** Rewrites the packet in place when needed and returns it. Anything that is not RTP is left alone. */
  apply(packet: Buffer): Buffer {
    if (packet.length < 12 || (packet[0]! & 0xc0) !== 0x80 || (packet[1]! >= 192 && packet[1]! <= 223)) return packet;
    const inSeq = packet.readUInt16BE(2);
    const inTs = packet.readUInt32BE(4);
    const at = this.now();
    let seq = (inSeq + this.seqOffset) & 0xffff;
    let ts = (inTs + this.tsOffset) >>> 0;
    if (this.lastSeq !== null) {
      const step = (seq - this.lastSeq) & 0xffff;
      const elapsed = Math.max(0, at - this.lastAt);
      const drift = ((ts - this.lastTs) | 0) - (elapsed * this.clockRate) / 1000;
      // Sequence went backwards or leapt, or the clock jumped: this is a new FFmpeg run.
      if (step === 0 || step > MAX_GAP || Math.abs(drift) > this.clockRate * 5) {
        seq = (this.lastSeq + 1) & 0xffff;
        ts = (this.lastTs + Math.max(1, Math.round((elapsed * this.clockRate) / 1000))) >>> 0;
        this.seqOffset = (seq - inSeq) & 0xffff;
        this.tsOffset = (ts - inTs) >>> 0;
      }
    }
    this.lastSeq = seq;
    this.lastTs = ts;
    this.lastAt = at;
    if (seq !== inSeq) packet.writeUInt16BE(seq, 2);
    if (ts !== inTs) packet.writeUInt32BE(ts, 4);
    return packet;
  }
}
