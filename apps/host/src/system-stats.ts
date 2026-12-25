import os from 'node:os';

export interface SystemStats {
  cpuPercent: number;
  cpuGhz: number;
  cpuModel: string;
  cpuThreads: number;
  ramPercent: number;
  ramUsedGb: number;
  ramTotalGb: number;
  hostName: string;
  gpuPercent?: number | null;
  gpuMemoryUsedMb?: number | null;
  gpuSource?: 'nvidia-smi' | null;
  gpuVendorSupport?: 'nvidia-live' | 'amd-unsupported' | 'intel-unsupported' | 'unknown';
  rttMs?: number | null;
  sessionId?: string | null;
  receiverJitterMs?: number | null;
  receiverPacketsLost?: number | null;
  receiverPacketsReceived?: number | null;
  receiverPacketLossPercent?: number | null;
  videoPacketsSent?: number | null;
  audioPacketsSent?: number | null;
  videoBitrateKbps?: number | null;
  audioBitrateKbps?: number | null;
  videoFps?: number | null;
  connectionPath?: 'direct' | 'relay' | null;
  candidateLocalType?: string | null;
  candidateRemoteType?: string | null;
  candidateTransport?: string | null;
  sessionState?: string;
}

interface OsLike {
  cpus(): Array<{ model?: string; speed: number; times: { user: number; nice: number; sys: number; idle: number; irq: number } }>;
  totalmem(): number;
  freemem(): number;
  hostname?(): string;
}

/** Real host numbers from the operating system (no GPU figure: the OS does not expose one portably). */
/** Computer name for display only: control characters removed, bounded, never empty. */
export function safeHostName(raw: unknown): string {
  const cleaned = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f<>&"']/g, '').trim().slice(0, 63) : '';
  return cleaned || 'This PC';
}

export function createStatsReader(source: OsLike = os) {
  const snapshot = () => {
    let idle = 0; let total = 0;
    for (const cpu of source.cpus()) {
      const t = cpu.times;
      idle += t.idle; total += t.user + t.nice + t.sys + t.idle + t.irq;
    }
    return { idle, total };
  };
  let previous = snapshot();
  let lastPercent = 0;
  return function read(): SystemStats {
    const now = snapshot();
    const totalDelta = now.total - previous.total;
    if (totalDelta > 0) lastPercent = Math.max(0, Math.min(100, Math.round(100 * (1 - (now.idle - previous.idle) / totalDelta))));
    previous = now;
    const cpus = source.cpus();
    const totalMem = source.totalmem();
    const used = Math.max(0, totalMem - source.freemem());
    return {
      cpuPercent: lastPercent,
      cpuModel: safeHostName(cpus[0]?.model).replace(/\s+/g, ' ') === 'This PC' ? '' : safeHostName(cpus[0]?.model).replace(/\s+/g, ' '),
      cpuThreads: cpus.length,
      cpuGhz: cpus.length ? Math.round(cpus[0].speed / 100) / 10 : 0,
      ramPercent: totalMem ? Math.round(100 * used / totalMem) : 0,
      ramUsedGb: Math.round(used / 1024 ** 3 * 10) / 10,
      ramTotalGb: Math.round(totalMem / 1024 ** 3 * 10) / 10,
      hostName: safeHostName(source.hostname?.())
    };
  };
}
