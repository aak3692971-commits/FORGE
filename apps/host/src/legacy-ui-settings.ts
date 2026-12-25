/**
 * Compatibility boundary for the original FORGE V1 settings renderer.
 * The renderer uses a flat v1 settings document; the host uses validated v4
 * config. Keep UI-only choices persisted separately and keep native host
 * settings in their existing, authoritative config.json.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { HostConfig } from './config.js';

export type LegacyUiSetting = string | number | boolean;
export type LegacyUiSettings = Record<string, LegacyUiSetting>;

const CHOICES: Record<string, readonly string[]> = {
  theme: ['midnight', 'obsidian', 'earth'],
  accent: ['cyan', 'blue', 'violet', 'amber', 'emerald', 'rose'],
  language: ['English', 'Spanish', 'French'],
  connectionMode: ['automatic', 'direct', 'relay'],
  pairingCodeLifetime: ['2', '5', '10'],
  resolution: ['720p', '1080p', '1440p'],
  controllerLayout: ['xbox', 'playstation'],
  frameRate: ['30', '60'],
  encoder: ['auto', 'nvenc', 'amf', 'qsv', 'software'],
  audioCapture: ['system', 'application', 'muted'],
  updateChannel: ['stable', 'beta']
};
const SWITCHES = new Set([
  'reducedMotion', 'startWithWindows', 'minimizeToTray',
  'relayFallback', 'adaptiveQuality', 'automaticUpdateChecks',
  'requireDeviceApproval', 'encryptSessions', 'diagnosticLogging', 'shareCrashReports'
]);
const MAX_BYTES = 32 * 1024;

/** Refuse unknown keys rather than letting arbitrary IPC objects become stored app data. */
export function sanitizeLegacyUiSettings(raw: unknown): LegacyUiSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Settings must be an object.');
  const input = raw as Record<string, unknown>;
  const out: LegacyUiSettings = {};
  for (const [key, value] of Object.entries(input)) {
    if (key in CHOICES) {
      if (typeof value !== 'string' || !CHOICES[key].includes(value)) throw new Error(`Invalid setting: ${key}`);
      out[key] = value;
    } else if (SWITCHES.has(key)) {
      if (typeof value !== 'boolean') throw new Error(`Invalid setting: ${key}`);
      out[key] = value;
    } else if (key === 'profileName') {
      if (typeof value !== 'string' || value.length > 40) throw new Error('Invalid profile name.');
      out[key] = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32) || 'My PC';
    } else if (key === 'bitrateMbps') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 5 || value > 100 || value % 5 !== 0) throw new Error('Invalid bitrate.');
      out[key] = value;
    } // Unknown keys are never persisted.
  }
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > MAX_BYTES) throw new Error('Settings exceed size limit.');
  return out;
}

/** The host config remains the source of truth for settings that affect native behavior. */
export function legacySettingsFromConfig(config: HostConfig, saved: LegacyUiSettings = {}): LegacyUiSettings {
  return {
    ...saved,
    theme: config.appearance.theme,
    accent: config.appearance.accent,
    reducedMotion: config.appearance.reducedMotion,
    startWithWindows: config.startWithWindows,
    minimizeToTray: config.keepInTray,
    profileName: config.profileName,
    resolution: config.qualityPreset === '480p' ? '720p' : config.qualityPreset,
    frameRate: String(config.video.fps),
    encoder: config.streaming.encoder === 'x264' ? 'software' : config.streaming.encoder
  };
}

export function nativeConfigPatchFromLegacy(settings: LegacyUiSettings): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const appearance: Record<string, unknown> = {};
  for (const key of ['theme', 'accent', 'reducedMotion']) if (key in settings) appearance[key] = settings[key];
  if (Object.keys(appearance).length) patch.appearance = appearance;
  if (typeof settings.profileName === 'string') patch.profileName = settings.profileName;
  if (typeof settings.startWithWindows === 'boolean') patch.startWithWindows = settings.startWithWindows;
  if (typeof settings.minimizeToTray === 'boolean') patch.keepInTray = settings.minimizeToTray;
  if (typeof settings.resolution === 'string' && ['720p', '1080p', '1440p'].includes(settings.resolution)) patch.qualityPreset = settings.resolution;
  if (typeof settings.encoder === 'string') patch.streaming = { encoder: settings.encoder === 'software' ? 'x264' : settings.encoder };
  return patch;
}

export class LegacyUiSettingsStore {
  private saveQueue: Promise<void> = Promise.resolve();
  constructor(private readonly userData: string) {}
  private get file(): string { return path.join(this.userData, 'ui-settings.json'); }

  async getAll(config: HostConfig): Promise<LegacyUiSettings> {
    let values: LegacyUiSettings = {};
    try {
      const content = await readFile(this.file, 'utf8');
      if (Buffer.byteLength(content, 'utf8') <= MAX_BYTES) {
        const parsed: unknown = JSON.parse(content);
        const contents = parsed && typeof parsed === 'object' && 'settings' in parsed ? parsed.settings : parsed;
        values = sanitizeLegacyUiSettings(contents);
      }
    } catch { /* Missing or invalid UI-only settings never corrupt host configuration. */ }
    return legacySettingsFromConfig(config, values);
  }

  async setAll(raw: unknown): Promise<LegacyUiSettings> {
    const values = sanitizeLegacyUiSettings(raw);
    // Serialize snapshot writes; two rapid changes must never overwrite newer data.
    const operation = this.saveQueue.then(async () => {
      await mkdir(this.userData, { recursive: true });
      const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ schemaVersion: 1, settings: values }, null, 2), { mode: 0o600, flag: 'wx' });
        await rename(temporary, this.file);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
    });
    this.saveQueue = operation.then(() => undefined, () => undefined);
    await operation;
    return values;
  }
}
