/** Privacy-first diagnostics bundle builder. Only allow-listed fields are exported. */
const SECRET_KEY = /(password|passwd|token|secret|api.?key|private.?key|authorization|cookie|pin|credential|signature|device.?id|session.?id|fingerprint|ffmpeg.?path|audio.?device|username|(?:^|[._-])path(?:$|[._-])|file.?name|\bcwd\b|working.?directory|home.?dir)/i;
const MAX_LOG_BYTES = 512 * 1024;

function safeNumber(value: unknown, min = 0, max = 1_000_000): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.slice(0, 100).map(item => redactValue(item, depth + 1));
  if (!value || typeof value !== 'object') return typeof value === 'string' ? redactDiagnosticsText(value) : value;
  const clean: Record<string, unknown> = {};
  let redactedField = 0;
  for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
    if (SECRET_KEY.test(key)) {
      // Do not preserve sensitive property names (for example, `username`) in exports.
      clean[`redactedField${redactedField++}`] = '[REDACTED]';
      continue;
    }
    clean[key] = redactValue(child, depth + 1);
  }
  return clean;
}

export function redactDiagnosticsText(input: string): string {
  return input
    .slice(-MAX_LOG_BYTES)
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(turns?):(?:\/\/)?[^\s:/@]+:[^\s/@]+@/gi, '$1:[REDACTED]@')
    .replace(/([?&\s,;])(?:password|passwd|token|secret|pin|credential|api[_-]?key|authorization)=[^&\s,;]*/gi, '$1[REDACTED_FIELD]=[REDACTED]')
    .replace(/("(?:password|passwd|token|secret|pin|credential|apiKey|privateKey|authorization|signature|deviceId|sessionId|fingerprint)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
    .replace(/(wss?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/\b[A-Z]:\\[^\r\n\"]*/g, '[LOCAL_PATH]')
    .replace(/\/(?:home|Users|private|var|tmp)\/[^\s\"]+/g, '[LOCAL_PATH]');
}

export interface DiagnosticsInput {
  generatedAt: string;
  appVersion: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  electronVersion: string;
  osRelease: string;
  appPackaged: boolean;
  stats: { cpuPercent?: unknown; ramPercent?: unknown; cpuThreads?: unknown; ramTotalGb?: unknown };
  gpu: { status: string; source: string | null; vendorSupport: string };
  stream: { hostSessionState: string; encoderPreference: string; qualityPreset: string };
  network: { stunConfigured: boolean; turnConfigured: boolean; remoteAccessEnabled: boolean };
  logs: string;
}

export function buildDiagnosticsBundle(input: DiagnosticsInput) {
  const lines = input.logs.split(/\r?\n/).filter(Boolean).slice(-5000);
  const safeLogs = lines.map(line => {
    try { return JSON.stringify(redactValue(JSON.parse(line))); }
    catch { return redactDiagnosticsText(line); }
  }).join('\n').slice(-MAX_LOG_BYTES);

  return {
    app: 'FORGE Prototype',
    schemaVersion: 1,
    generatedAt: input.generatedAt,
    privacy: {
      redacted: true,
      uploaded: false,
      note: 'Generated locally. Credentials, pairing material, device/session identifiers and local file paths are redacted or omitted.'
    },
    runtime: {
      appVersion: input.appVersion,
      platform: input.platform,
      architecture: input.arch,
      nodeVersion: input.nodeVersion,
      electronVersion: input.electronVersion,
      osRelease: input.osRelease,
      packaged: input.appPackaged
    },
    system: {
      cpuPercent: safeNumber(input.stats.cpuPercent, 0, 100),
      ramPercent: safeNumber(input.stats.ramPercent, 0, 100),
      cpuThreads: safeNumber(input.stats.cpuThreads, 1, 1024),
      ramTotalGb: safeNumber(input.stats.ramTotalGb, 0, 4096)
    },
    gpu: {
      status: input.gpu.status,
      source: input.gpu.source,
      vendorSupport: input.gpu.vendorSupport
    },
    streaming: {
      sessionState: ['idle', 'negotiating', 'connected', 'closed', 'failed'].includes(input.stream.hostSessionState) ? input.stream.hostSessionState : 'unknown',
      encoderPreference: ['auto', 'nvenc', 'qsv', 'amf', 'mf', 'x264'].includes(input.stream.encoderPreference) ? input.stream.encoderPreference : 'unknown',
      qualityPreset: ['480p', '720p', '1080p', '1440p'].includes(input.stream.qualityPreset) ? input.stream.qualityPreset : 'unknown'
    },
    network: {
      stunConfigured: Boolean(input.network.stunConfigured),
      turnConfigured: Boolean(input.network.turnConfigured),
      remoteAccessEnabled: Boolean(input.network.remoteAccessEnabled)
    },
    logs: safeLogs
  };
}
