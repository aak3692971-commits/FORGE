import path from 'node:path';
import { access } from 'node:fs/promises';

/** Name of the FFmpeg binary FORGE bundles for Windows. */
export const BUNDLED_FFMPEG_NAME = 'ffmpeg.exe';

export type FfmpegSource = 'configured' | 'bundled' | 'path';

export interface FfmpegLocation {
  /** Value passed to `spawn`. Either an absolute file path or a bare command resolved through PATH. */
  path: string;
  source: FfmpegSource;
}

export interface LocateFfmpegOptions {
  /** `streaming.ffmpegPath` from the host settings. The default value means "use whatever FORGE ships". */
  configuredPath: string;
  /** Directories that may contain a bundled ffmpeg.exe, in priority order (packaged resources first). */
  vendorDirs: readonly string[];
  platform?: NodeJS.Platform;
  /** Injectable for tests. Must resolve true only for an existing file. */
  exists?: (file: string) => Promise<boolean>;
}

async function fileExists(file: string): Promise<boolean> {
  try { await access(file); return true; } catch { return false; }
}

/**
 * Decide which FFmpeg binary the capture engine should run.
 *
 * - A path the user changed from the default is always respected as-is.
 * - With the default setting, a bundled `vendor/ffmpeg.exe` wins over whatever happens to be on PATH,
 *   so a packaged FORGE does not depend on a separate FFmpeg install.
 * - If nothing is bundled, the bare command is returned and Windows resolves it through PATH.
 *
 * This only locates a file. It does not prove the binary runs, supports an encoder, or can capture.
 */
export async function locateFfmpeg(options: LocateFfmpegOptions): Promise<FfmpegLocation> {
  const configured = options.configuredPath.trim();
  const isDefault = configured.toLowerCase() === BUNDLED_FFMPEG_NAME;
  if (!isDefault) return { path: configured, source: 'configured' };
  if ((options.platform ?? process.platform) !== 'win32') return { path: configured, source: 'path' };
  const exists = options.exists ?? fileExists;
  for (const directory of options.vendorDirs) {
    const candidate = path.join(directory, BUNDLED_FFMPEG_NAME);
    if (await exists(candidate)) return { path: candidate, source: 'bundled' };
  }
  return { path: configured, source: 'path' };
}
