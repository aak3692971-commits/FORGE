import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

export interface GpuTelemetry {
  gpuPercent: number | null;
  gpuMemoryUsedMb: number | null;
  source: 'nvidia-smi' | null;
  status: 'reported' | 'not-reported';
  vendorSupport: 'nvidia-live' | 'amd-unsupported' | 'intel-unsupported' | 'unknown';
}

export interface GpuCommandRunner {
  (command: string, args: string[], options: { timeout: number; windowsHide: boolean; maxBuffer: number }): Promise<{ stdout: string }>;
}

export function parseNvidiaSmi(output: unknown): { gpuPercent: number; gpuMemoryUsedMb: number } | null {
  if (typeof output !== 'string' || !output.trim()) return null;
  const rows = output.trim().split(/\r?\n/).map(line => line.split(',').map(part => part.trim()));
  const values: Array<{ utilization: number; memory: number }> = [];
  for (const row of rows) {
    if (row.length !== 2) return null;
    const utilization = Number(row[0]);
    const memory = Number(row[1]);
    // Do not silently average only the GPUs that happened to return valid data.
    if (!Number.isFinite(utilization) || utilization < 0 || utilization > 100 || !Number.isFinite(memory) || memory < 0) return null;
    values.push({ utilization, memory });
  }
  if (!values.length) return null;
  return {
    gpuPercent: Math.round(values.reduce((sum, value) => sum + value.utilization, 0) / values.length),
    gpuMemoryUsedMb: Math.round(values.reduce((sum, value) => sum + value.memory, 0))
  };
}

/** NVIDIA-only live telemetry. Other vendors or missing drivers report null instead of fabricated values. */
export function createGpuTelemetryReader(options: {
  platform?: string;
  runner?: GpuCommandRunner;
  cacheMs?: number;
  now?: () => number;
} = {}) {
  const platform = options.platform ?? process.platform;
  const runner = options.runner ?? (async (command, args, runOptions) => execFile(command, args, runOptions));
  const cacheMs = Math.max(1000, Math.min(60_000, options.cacheMs ?? 5000));
  const now = options.now ?? Date.now;
  let cachedAt = 0;
  let cached: GpuTelemetry = { gpuPercent: null, gpuMemoryUsedMb: null, source: null, status: 'not-reported', vendorSupport: 'unknown' };
  let pending: Promise<GpuTelemetry> | null = null;

  return async function readGpuTelemetry(): Promise<GpuTelemetry> {
    const time = now();
    if (cachedAt && time - cachedAt < cacheMs) return cached;
    if (pending) return pending;
    if (platform !== 'win32') {
      cachedAt = time;
      cached = { gpuPercent: null, gpuMemoryUsedMb: null, source: null, status: 'not-reported', vendorSupport: 'unknown' };
      return cached;
    }
    pending = (async () => {
      try {
        const result = await runner('nvidia-smi', [
          '--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits'
        ], { timeout: 1200, windowsHide: true, maxBuffer: 16 * 1024 });
        const parsed = parseNvidiaSmi(result.stdout);
        cached = parsed
          ? { ...parsed, source: 'nvidia-smi', status: 'reported', vendorSupport: 'nvidia-live' }
          : { gpuPercent: null, gpuMemoryUsedMb: null, source: null, status: 'not-reported', vendorSupport: 'nvidia-live' };
      } catch {
        cached = { gpuPercent: null, gpuMemoryUsedMb: null, source: null, status: 'not-reported', vendorSupport: 'nvidia-live' };
      }
      cachedAt = now();
      return cached;
    })();
    try { return await pending; }
    finally { pending = null; }
  };
}
