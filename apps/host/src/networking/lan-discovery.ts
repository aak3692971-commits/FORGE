import dgram from 'node:dgram';

/** UDP port the PC listens on so a paired phone can find it again after the router hands out a new address. */
export const DISCOVERY_PORT = 48601;
export const DISCOVERY_PROBE = 'FORGE-DISCOVER/1';
const MAX_PROBE_BYTES = 64;
const MAX_REPLIES_PER_SOURCE_PER_SECOND = 4;

/**
 * The reply carries only the PC's public device id, signaling port and (when known) the public certificate
 * fingerprint (`fp`, 64 lowercase hex characters, same format as the pairing link). It has no PIN, key or name.
 * The fingerprint lets a phone pair with only the PIN. The phone still has to match the id it paired with
 * and pass the pinned-certificate check on the connection that follows.
 */
export function buildDiscoveryReply(hostDeviceId: string, port: number, fingerprint256?: string | null): string {
  const fp = normalizeFingerprint(fingerprint256);
  return JSON.stringify(fp ? { forge: 1, id: hostDeviceId, port, fp } : { forge: 1, id: hostDeviceId, port });
}

/** "AB:CD:..." or "abcd..." to 64 lowercase hex characters, or null if it is not a SHA-256 fingerprint. */
export function normalizeFingerprint(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const hex = value.replace(/:/g, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

export function isDiscoveryProbe(message: Buffer): boolean {
  return message.length <= MAX_PROBE_BYTES && message.toString('utf8').trim() === DISCOVERY_PROBE;
}

export interface DiscoveryResponder { readonly port: number; close(): Promise<void>; }

export interface DiscoveryOptions {
  hostDeviceId: string;
  /** Read at reply time: the signaling port can change if the preferred one was busy at startup. */
  getSignalingPort: () => number | null;
  /** Read at reply time. The certificate fingerprint (SHA-256) the phone should pin; omitted from the reply when null. */
  getFingerprint?: () => string | null;
  /** 0 picks any free port (tests). */
  port?: number;
  bindAddress?: string;
  log?: (level: 'INFO' | 'WARN', message: string, fields?: Record<string, unknown>) => void;
}

/** Start the responder. Never throws: discovery is a convenience, so a busy port just means no discovery. */
export async function startDiscoveryResponder(options: DiscoveryOptions): Promise<DiscoveryResponder | null> {
  const log = options.log ?? (() => {});
  const socket = dgram.createSocket('udp4');
  const recent = new Map<string, { windowStart: number; count: number }>();

  socket.on('message', (message, remote) => {
    if (!isDiscoveryProbe(message)) return;
    const port = options.getSignalingPort();
    if (!port) return;
    const now = Date.now();
    const entry = recent.get(remote.address);
    if (!entry || now - entry.windowStart >= 1000) recent.set(remote.address, { windowStart: now, count: 1 });
    else if (++entry.count > MAX_REPLIES_PER_SOURCE_PER_SECOND) return;
    if (recent.size > 256) for (const [key, value] of recent) if (now - value.windowStart >= 1000) recent.delete(key);
    socket.send(buildDiscoveryReply(options.hostDeviceId, port, options.getFingerprint?.() ?? null), remote.port, remote.address, () => {});
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      socket.once('error', onError);
      socket.bind(options.port ?? DISCOVERY_PORT, options.bindAddress ?? '0.0.0.0', () => { socket.off('error', onError); resolve(); });
    });
  } catch (error) {
    try { socket.close(); } catch { /* never bound */ }
    log('WARN', 'LAN discovery is unavailable; phones will use their saved address', { reason: error instanceof Error ? error.message : String(error) });
    return null;
  }
  socket.on('error', error => log('WARN', 'LAN discovery socket error', { reason: error.message }));
  const bound = socket.address().port;
  log('INFO', 'LAN discovery listening', { port: bound });
  return {
    port: bound,
    close: () => new Promise<void>(resolve => { try { socket.close(() => resolve()); } catch { resolve(); } })
  };
}
