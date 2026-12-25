import { LayoutController } from './layout/layout-controller.js';
import { KeyMapStore } from './input/key-map-store.js';
import { KeyMapper, type MapperDirection } from './input/key-mapper.js';
import { resolveEffectiveMapperDirection } from './input/input-mode.js';
import { InputManager } from './input/input-manager.js';
import { WindowsInputSink } from './input/windows-send-input.js';
import { VirtualGamepadSink, CompositeInputSink } from './input/virtual-gamepad.js';
import { LayoutStore } from './layout/layout-store.js';
import {
  app,
  BrowserWindow,
  dialog,
  protocol,
  ipcMain,
  session,
  screen,
  nativeImage,
  type IpcMainInvokeEvent
} from 'electron';
import path from 'node:path';
import { release as osRelease } from 'node:os';
import { fileURLToPath } from 'node:url';
import { showConnectNotice } from './connect-notice.js';
import { Lifecycle } from './lifecycle.js';
import { initLogger, log, getLogFilePath } from './logger.js';
import { DEFAULT_CONFIG, loadConfig, saveConfig, normalize, type HostConfig, mergeConfigPatch } from './config.js';
import { LibraryController } from './library-controller.js';
import { coversPath, shotsPath } from './library-store.js';
import { createMetadataProviders } from './metadata-providers.js';
import { OrbitSearchService, ORBIT_MAX_QUERY, loadDefaultOrbitApi, type OrbitLoaded } from './orbit/orbit-search.js';
import type { ExecutableInfo } from './executable-info.js';
import { loadOrbitAliases, loadOrbitKeys } from './orbit/orbit-keys.js';
import { readFile, access, stat, writeFile, open, chmod, rm } from 'node:fs/promises';
import { inspectPatchZip, toPreview, patchPaths, launchApply, launchRollback, launchRecovery, findInterruptedTransaction, readHistory, rollbackCandidate, takeLastResult, pruneOldBackups, pruneOldStaging, type StagedPatch, type LaunchEnv } from './patch-installer/index.js';
import { checkUpdate, downloadAndStage, launchExternalUpdater, stageUpdaterScript, loadUpdateSettings, saveUpdateSettings, isUpdateConfigured, validateManifest, verifyManifestSignature, compareVersions, type UpdateManifest } from './update/index.js';
import { createStatsReader } from './system-stats.js';
import { createGpuTelemetryReader } from './performance/gpu-telemetry.js';
import { readIceConfig, type IceConfig } from './networking/ice.js';
import { NetworkService, lanAddresses } from './networking/network-service.js';
import { OutsideTunnel, DirectAccess, parseOutsideCode, type OutsideAccess } from './networking/outside-access.js';
import { CaptureEngine } from './streaming/capture-engine.js';
import { locateFfmpeg } from './streaming/ffmpeg-locate.js';
import { HostSessionService, type HostSessionCapture } from './webrtc/host-session-service.js';
import { NodeDataChannelTransport, loadNodeDataChannel } from './webrtc/node-datachannel-transport.js';
import { loadOrCreateIdentity } from './networking/security.js';
import { LegacyUiSettingsStore, nativeConfigPatchFromLegacy, sanitizeLegacyUiSettings } from './legacy-ui-settings.js';
import os from 'node:os';
import { SunshineManager } from './engine/sunshine-manager.js';
import { createLoginStore } from './engine/engine-login-store.js';
import { EngineService } from './engine/engine-service.js';
import { planRoutes, type PcAddress } from './engine/route-planner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Use the selected product identity for Electron windowing and user-data naming.
app.setName('FORGE');
protocol.registerSchemesAsPrivileged([{ scheme: 'forge-cover', privileges: { secure: true, standard: true, supportFetchAPI: true } }]);

const readStats = createStatsReader();
const readGpuTelemetry = createGpuTelemetryReader();
const lifecycle = new Lifecycle();
let mainWindow: BrowserWindow | null = null;
let keyMapStore: KeyMapStore;
let keyMapper: KeyMapper;
let inputManager: InputManager | null = null;
let virtualGamepadAvailable = false;
let virtualGamepadUnavailableReason: string | null = 'Input pipeline has not initialized';
let config: HostConfig = normalize(DEFAULT_CONFIG);
let configMutationQueue: Promise<unknown> = Promise.resolve();
let startupPreferenceWarning: string | null = null;
let shutdownRequested = false;
const library = new LibraryController(createMetadataProviders());
const orbit = new OrbitSearchService();
const pendingOrbitLoads = new Map<string, OrbitLoaded>();
const layoutController = new LayoutController(new LayoutStore(path.join(app.getPath('userData'), 'control-layouts.json')));
const legacyUiSettings = new LegacyUiSettingsStore(app.getPath('userData'));
let networkService: NetworkService | null = null;
let outsideTunnel: OutsideTunnel | null = null;
let directAccess: DirectAccess | null = null;
let hostSessions: HostSessionService | null = null;
let engineService: EngineService | null = null;
let hostDeviceId: string | null = null;


function applyCurrentKeyMap(): MapperDirection {
  const effective = resolveEffectiveMapperDirection(keyMapStore.getDirection(), virtualGamepadAvailable);
  keyMapper.setProfile(keyMapStore.getActiveProfile());
  keyMapper.setDirection(effective);
  inputManager?.setKeyMapper(keyMapper);
  return effective;
}

function keyMapResponse(state: ReturnType<KeyMapStore['snapshot']>) {
  const effective = resolveEffectiveMapperDirection(keyMapStore.getDirection(), virtualGamepadAvailable);
  const effectiveMode = effective === 'to-controller' ? 'controller' : effective === 'to-keyboard' ? 'keyboard' : 'off';
  return {
    ...state,
    effectiveMode,
    virtualGamepadAvailable,
    virtualGamepadUnavailableReason
  };
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  return Boolean(
    mainWindow &&
      !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents &&
      lifecycle.canAcceptWork()
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function serializeConfigMutation<T>(work: () => Promise<T>): Promise<T> {
  const operation = configMutationQueue.then(work, work);
  configMutationQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

async function reconcileWindowsStartup(enabled: boolean): Promise<void> {
  startupPreferenceWarning = null;
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    app.setLoginItemSettings({ openAtLogin: enabled });
    const actual = app.getLoginItemSettings();
    if (Boolean(actual.openAtLogin) !== enabled) {
      startupPreferenceWarning = 'Windows did not confirm the startup preference. Check the app startup registration.';
      await log('WARN', 'Windows startup preference did not match saved config', { requested: enabled, actual: actual.openAtLogin });
    }
  } catch (error) {
    startupPreferenceWarning = 'Settings were saved, but the Windows startup preference could not be applied.';
    await log('WARN', 'Could not apply Windows startup preference', { error: String(error) });
  }
}

async function commitConfig(next: HostConfig): Promise<HostConfig> {
  const previousStartWithWindows = config.startWithWindows;
  const saved = await saveConfig(next);
  config = saved;
  if (previousStartWithWindows !== saved.startWithWindows) {
    await reconcileWindowsStartup(saved.startWithWindows);
  }
  return config;
}

type PublicCover = { mime: string; url: string };
type PublicRating = {
  source: string;
  kind?: 'critic' | 'players' | 'community';
  score?: number;
  outOf?: number;
  count?: number;
  label?: string;
  display?: string;
  context?: string;
  url?: string;
};
type PublicMetadata = {
  title: string;
  description: string;
  genres: string[];
  gameType: string;
  platform: string;
  provider: string;
  sourceUrl: string;
  cover?: PublicCover;
  logo?: PublicCover;
  releaseDate?: string;
  shortDescription?: string;
  developers?: string[];
  publishers?: string[];
  screenshots?: string[];
  steamAppId?: string;
  requirements?: { minimum?: string; recommended?: string };
  ratings?: PublicRating[];
};
type PublicGame = {
  id: string;
  name: string;
  exePath: string;
  status: string;
  executableInfo?: ExecutableInfo;
  metadata?: PublicMetadata;
  playTimeSeconds: number;
  lastPlayedAt?: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
};

function publicGame(game: {
  id: string;
  name: string;
  exePath: string;
  status: string;
  executableInfo?: ExecutableInfo;
  metadata?: {
    title: string;
    description: string;
    genres: string[];
    gameType: string;
    platform: string;
    provider: string;
    sourceUrl: string;
    cover?: { path: string; mime: string };
    logo?: { path: string; mime: string; source: string };
    releaseDate?: string;
    shortDescription?: string;
    developers?: string[];
    publishers?: string[];
    screenshots?: Array<{ file: string; mime: string }>;
    steamAppId?: string;
    requirements?: { minimum?: string; recommended?: string };
    ratings?: PublicRating[];
  };
  playTimeSeconds: number;
  lastPlayedAt?: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}): PublicGame {
  const metadata: PublicMetadata | undefined = game.metadata
    ? {
        title: game.metadata.title,
        description: game.metadata.description,
        genres: Array.isArray(game.metadata.genres) ? game.metadata.genres : [],
        gameType: game.metadata.gameType,
        platform: game.metadata.platform,
        provider: game.metadata.provider,
        sourceUrl: game.metadata.sourceUrl,
        releaseDate: game.metadata.releaseDate,
        shortDescription: game.metadata.shortDescription,
        developers: game.metadata.developers,
        publishers: game.metadata.publishers,
        steamAppId: game.metadata.steamAppId,
        requirements: game.metadata.requirements,
        ratings: Array.isArray(game.metadata.ratings) ? game.metadata.ratings.map((rating) => ({ ...rating })) : undefined,
        screenshots: Array.isArray(game.metadata.screenshots) ? game.metadata.screenshots.map((_s, i) => `forge-cover://${game.id}/shot/${i + 1}`) : undefined,
        cover: game.metadata.cover
          ? { mime: game.metadata.cover.mime, url: `forge-cover://${game.id}` }
          : undefined,
        logo: game.metadata.logo
          ? { mime: game.metadata.logo.mime, url: `forge-cover://${game.id}/logo` }
          : undefined
      }
    : undefined;
  return {
    id: game.id,
    name: game.name,
    exePath: game.exePath,
    status: game.status,
    executableInfo: game.executableInfo ? { ...game.executableInfo } : undefined,
    metadata,
    playTimeSeconds: game.playTimeSeconds,
    lastPlayedAt: game.lastPlayedAt,
    pinned: game.pinned,
    createdAt: game.createdAt,
    updatedAt: game.updatedAt
  };
}

async function registerCoverProtocol(): Promise<void> {
  protocol.handle('forge-cover', async (request) => {
    const url = new URL(request.url);
    const match = url.hostname.match(/^game_[a-f0-9]{24}$/);
    if (!match) return new Response('Not found', { status: 404 });
    const userData = app.getPath('userData');
    const mimeFor = (ext: string) => ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    // forge-cover://<gameId>/shot/<n>  ->  screenshot n (1-based) saved by FORGE ORBIT
    const shot = url.pathname.match(/^\/shot\/([1-9]\d?)$/);
    if (shot) {
      const n = String(Number(shot[1])).padStart(2, '0');
      for (const ext of ['jpg', 'png', 'webp']) {
        try {
          const bytes = await readFile(path.join(userData, 'shots', match[0], `${n}.${ext}`));
          return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': mimeFor(ext), 'cache-control': 'no-store' } });
        } catch { /* try next */ }
      }
      return new Response('Not found', { status: 404 });
    }
    if (url.pathname === '/logo') {
      for (const ext of ['png', 'webp']) {
        try {
          const bytes = await readFile(path.join(userData, 'covers', `${match[0]}-logo.${ext}`));
          return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': mimeFor(ext), 'cache-control': 'no-store' } });
        } catch { /* next image extension */ }
      }
      return new Response('Not found', { status: 404 });
    }
    if (url.pathname !== '' && url.pathname !== '/') return new Response('Not found', { status: 404 });
    for (const ext of ['jpg', 'png', 'webp']) {
      try {
        const bytes = await readFile(path.join(userData, 'covers', `${match[0]}.${ext}`));
        return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': mimeFor(ext), 'cache-control': 'no-store' } });
      } catch { /* try next */ }
    }
    return new Response('Not found', { status: 404 });
  });
}

ipcMain.handle('layout:list', async (event) => { if (!isTrustedSender(event)) throw new Error('Untrusted sender'); return layoutController.list(); });
ipcMain.handle('layout:save', async (event, layout) => { if (!isTrustedSender(event)) throw new Error('Untrusted sender'); return layoutController.save(layout); });
ipcMain.handle('layout:remove', async (event, id) => { if (!isTrustedSender(event)) throw new Error('Untrusted sender'); return layoutController.remove(String(id)); });

function createWindow(): BrowserWindow {
  // Host UI follows the display work area (not stream resolution).
  const display = screen.getPrimaryDisplay();
  const work = display.workAreaSize;
  // Opens at 1080p (or the biggest size the screen allows).
  const width = Math.min(work.width, 1920);
  const height = Math.min(work.height, 1080);
  const window = new BrowserWindow({
    width,
    height,
    minWidth: 760,
    minHeight: 560,
    show: false,
    frame: false,
    backgroundColor: '#0B0C0E',
    icon: path.join(__dirname, 'ui', 'assets', 'app-icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged
    }
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, _validatedURL, isMainFrame) => {
    if (isMainFrame) void log('WARN', 'Renderer failed to load', { errorCode });
  });
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });
  void window.loadFile(path.join(__dirname, 'ui', 'index.html'));
  return window;
}

async function bootstrap(): Promise<void> {
  if (!gotLock) return;
  await app.whenReady();
  app.setAppUserModelId('com.forge.desktop');
  await initLogger();
  // A patch run that died half-way (power cut, crash) is undone before anything else starts.
  try {
    const patchState = patchPaths(app.getPath('userData'));
    const interrupted = await findInterruptedTransaction(patchState);
    if (interrupted) {
      await log('WARN', 'Interrupted patch found; restoring the backup', { state: interrupted.state });
      await launchRecovery({
        userData: app.getPath('userData'), targetRoot: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath(), layout: app.isPackaged ? 'installed' : 'source',
        currentVersion: app.getVersion(), parentPid: process.pid, execPath: process.execPath, runnerSource: path.join(__dirname, 'patch-installer', 'apply-patch-runner.mjs'),
        relaunch: app.isPackaged ? { command: process.execPath, args: [], cwd: path.dirname(process.execPath) } : { command: process.execPath, args: [app.getAppPath()], cwd: app.getAppPath() }
      }, interrupted);
      shutdownRequested = true;
      app.exit(0);
      return;
    }
    await pruneOldStaging(patchState);
    await pruneOldBackups(patchState);
  } catch (error) { await log('WARN', 'Patch recovery check failed', { error: String(error) }); }
  await registerCoverProtocol();
  config = await loadConfig();
  await reconcileWindowsStartup(config.startWithWindows);
  await library.init();
  await layoutController.ensureDefaults();
  keyMapStore = new KeyMapStore(path.join(app.getPath('userData'), 'keymaps.json'));
  await keyMapStore.load();
  keyMapper = new KeyMapper();
  keyMapper.setProfile(keyMapStore.getActiveProfile());
  try {
    const kb = new WindowsInputSink();
    const pad = new VirtualGamepadSink();
    virtualGamepadAvailable = pad.available;
    virtualGamepadUnavailableReason = pad.unavailableReason;
    const sink = new CompositeInputSink(kb.available ? kb : null, pad.available ? pad : null);
    inputManager = new InputManager(sink);
    const effectiveDirection = applyCurrentKeyMap();
    await log('INFO', 'Input pipeline ready', {
      keyboard: kb.available,
      keyboardUnavailableReason: kb.unavailableReason,
      virtualGamepad: pad.available,
      virtualGamepadUnavailableReason: pad.unavailableReason,
      configuredMapMode: keyMapStore.snapshot().mode,
      effectiveMapMode: effectiveDirection === 'to-controller' ? 'controller' : effectiveDirection === 'to-keyboard' ? 'keyboard' : 'off'
    });
    if (kb.available && !pad.available) {
      await log('WARN', 'Virtual gamepad unavailable; configured controller mapping uses keyboard fallback', {
        reason: pad.unavailableReason
      });
    }
  } catch (error) {
    inputManager = null;
    await log('WARN', 'Input pipeline unavailable', { error: String(error) });
  }
  try {
    const identity = await loadOrCreateIdentity(app.getPath('userData'));
    hostDeviceId = identity.deviceId;
    let captureEngine: CaptureEngine | null = null;
    const sessionCapture: HostSessionCapture = {
      get active() { return captureEngine?.active ?? false; },
      async start(sink) {
        captureEngine?.stop();
        // Prefer the FFmpeg shipped with FORGE unless the user chose a custom path.
        const vendorDirs = app.isPackaged
          ? [path.join(process.resourcesPath, 'vendor')]
          : [path.join(app.getAppPath(), 'vendor'), path.resolve(app.getAppPath(), '../../vendor')];
        const ffmpeg = await locateFfmpeg({ configuredPath: config.streaming.ffmpegPath, vendorDirs });
        void log('INFO', 'ffmpeg_located', { source: ffmpeg.source, path: ffmpeg.path });
        // Quality and encoder are read per session so settings changes apply to the next connection.
        captureEngine = new CaptureEngine({ ...config.video, ...config.streaming, ffmpegPath: ffmpeg.path }, (event, fields) => { void log('INFO', event, fields as Record<string, unknown>); });
        await captureEngine.start(sink);
      },
      stop() { captureEngine?.stop(); captureEngine = null; }
    };
    hostSessions = new HostSessionService({
      onStateChange: state => {
        if (state === 'failed') showConnectNotice(false, 'Device not connected', 'The stream stopped. Check the FORGE log on this PC.');
      },
      signaling: () => networkService?.signaling ?? null,
      // LAN-first: host candidates are enough on the same Wi-Fi. STUN/TURN servers can be passed here for remote play.
      createTransport: async hooks => {
        // Same helper servers as the phone gets; on the home network the direct path is chosen anyway.
        const iceConfig = connectionHelpers();
        const transport = new NodeDataChannelTransport(await loadNodeDataChannel(), iceConfig,
          { ...hooks, log: (event, fields) => { void log('WARN', event, fields as Record<string, unknown> | undefined); } }, { ...config.video });
        return { adapter: transport, publisher: transport.publisher };
      },
      capture: () => sessionCapture,
      input: () => inputManager,
      log: (event, fields) => { void log('INFO', event, fields as Record<string, unknown> | undefined); }
    });
    // Helper servers for connections outside the home network. Nothing here is used when the phone and PC share a router.
    const DEFAULT_STUN = { urls: 'stun:stun.l.google.com:19302' };
    // Outside access: the code printed by the FORGE relay, pasted into outside-access.txt (or FORGE_OUTSIDE_CODE).
    let outside: OutsideAccess | null = null;
    try {
      const code = process.env.FORGE_OUTSIDE_CODE ?? await readFile(path.join(app.getPath('userData'), 'outside-access.txt'), 'utf8').catch(() => '');
      if (code.trim()) {
        outside = parseOutsideCode(code);
        if (!outside) void log('WARN', 'outside-access code is not valid and was ignored');
      }
    } catch { /* optional feature */ }
    const connectionHelpers = (): IceConfig => {
      let cfg: IceConfig = { iceServers: [], iceTransportPolicy: 'all' };
      try { cfg = readIceConfig(); } catch (error) { void log('WARN', 'ICE settings ignored', { error: String(error) }); }
      if (outside?.turn) cfg = { ...cfg, iceServers: [{ urls: outside.turn.url, username: outside.turn.username, credential: outside.turn.credential }, ...cfg.iceServers] };
      return cfg.iceServers.length ? cfg : { ...cfg, iceServers: [DEFAULT_STUN] };
    };
    const awayAddressFromEnv = (): string | null => {
      if (outside) return `${outside.host}:${outside.publicPort}`;
      const raw = (process.env.FORGE_PUBLIC_HOST ?? '').trim();
      if (/^(?:[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?$/i.test(raw)) return raw;
      // No relay and no manual address: use the direct route that FORGE opened through the router by itself.
      return directAccess?.status().address ?? null;
    };
    // Phones refresh their game list when the library changes. Bursts (e.g. metadata saves) are merged into one push.
    let libraryPushTimer: ReturnType<typeof setTimeout> | null = null;
    library.onChanged(() => {
      if (libraryPushTimer) clearTimeout(libraryPushTimer);
      libraryPushTimer = setTimeout(() => {
        libraryPushTimer = null;
        const told = networkService?.notifyLibraryChanged() ?? 0;
        if (told > 0) void log('INFO', 'library_changed_pushed', { phones: told });
      }, 1500);
    });
    networkService = new NetworkService({
      onDevicePaired: () => showConnectNotice(true, 'Device connected'),
      iceProvider: connectionHelpers,
      awayAddress: awayAddressFromEnv,
      userDataDir: app.getPath('userData'),
      identity,
      pinTtlMs: async () => {
        const minutes = Number((await legacyUiSettings.getAll(config)).pairingCodeLifetime ?? 5);
        return (['2', '5', '10'].includes(String(minutes)) ? minutes : 5) * 60_000;
      },
      libraryProvider: () => library.list().map(g => {
        const m = g.metadata;
        const year = m?.releaseDate ? Number(String(m.releaseDate).slice(0, 4)) : NaN;
        const ratings = (m?.ratings ?? []).filter(r => r && typeof r.source === 'string').slice(0, 8).map(r => ({
          source: r.source, kind: r.kind, score: r.score, outOf: r.outOf, count: r.count, display: r.display, label: r.label
        }));
        const first = (m?.ratings ?? []).find(r => typeof r.score === 'number' && typeof r.outOf === 'number' && r.outOf > 0);
        return {
          id: g.id,
          title: m?.title || g.name,
          pinned: g.pinned,
          isDlc: /\b(dlc|expansion|add-?on)\b/i.test(m?.gameType ?? ''),
          hasCover: Boolean(m?.cover),
          summary: (m?.description || m?.shortDescription || '').slice(0, 4000) || undefined,
          genres: m?.genres?.slice(0, 6),
          developer: m?.developers?.[0],
          releaseYear: Number.isInteger(year) && year > 1970 && year < 2100 ? year : undefined,
          rating: first ? Math.round((first.score! / first.outOf!) * 1000) / 10 : undefined,
          ratings
        };
      }),
      coverProvider: async gameId => {
        if (!/^game_[a-f0-9]{24}$/.test(gameId) || !library.list().some(g => g.id === gameId)) return null;
        for (const [ext, mime] of [['jpg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']] as const) {
          let bytes: Buffer;
          try { bytes = await readFile(path.join(coversPath(), `${gameId}.${ext}`)); } catch { continue; }
          try {
            // Phones only need a small poster; shrinking keeps the signaling message light on mobile data.
            const image = nativeImage.createFromBuffer(bytes);
            if (!image.isEmpty()) return { mime: 'image/jpeg', data: image.resize({ width: 360, quality: 'good' }).toJPEG(80).toString('base64') };
          } catch { /* fall back to the original file */ }
          if (bytes.byteLength <= 700 * 1024) return { mime, data: bytes.toString('base64') };
        }
        return null;
      },
      detailsProvider: async gameId => {
        if (!/^game_[a-f0-9]{24}$/.test(gameId)) return null;
        const game = library.list().find(g => g.id === gameId);
        if (!game) return null;
        const m = game.metadata;
        return {
          id: game.id,
          title: m?.title || game.name,
          description: m?.description || m?.shortDescription || undefined,
          genres: m?.genres,
          developers: m?.developers,
          publishers: m?.publishers,
          releaseDate: m?.releaseDate,
          requirements: m?.requirements,
          screenshotCount: m?.screenshots?.length ?? 0,
          ratings: (m?.ratings ?? []).filter(r => r && typeof r.source === 'string').slice(0, 8).map(r => ({
            source: r.source, kind: r.kind, score: r.score, outOf: r.outOf, count: r.count, display: r.display, label: r.label
          }))
        };
      },
      shotProvider: async (gameId, index) => {
        if (!/^game_[a-f0-9]{24}$/.test(gameId) || !Number.isInteger(index) || index < 1 || index > 12) return null;
        if (!library.list().some(g => g.id === gameId)) return null;
        const n = String(index).padStart(2, '0');
        for (const [ext, mime] of [['jpg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']] as const) {
          let bytes: Buffer;
          try { bytes = await readFile(path.join(shotsPath(), gameId, `${n}.${ext}`)); } catch { continue; }
          try {
            // A phone screen needs far less than the stored screenshot; shrinking keeps mobile data light.
            const image = nativeImage.createFromBuffer(bytes);
            if (!image.isEmpty()) return { mime: 'image/jpeg', data: image.resize({ width: 960, quality: 'good' }).toJPEG(72).toString('base64') };
          } catch { /* fall back to the original file */ }
          if (bytes.byteLength <= 700 * 1024) return { mime, data: bytes.toString('base64') };
        }
        return null;
      },
      onGameLaunch: async (peerId, gameId) => {
        if (!/^game_[a-f0-9]{24}$/.test(gameId)) return { ok: false, error: 'game_not_found' };
        try {
          await library.launch(gameId);
          await log('INFO', 'Game launched by a paired phone', { peerId, gameId });
          return { ok: true };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // Already running is fine: the phone can simply start streaming it.
          if (/already starting or running/i.test(message)) return { ok: true };
          await log('WARN', 'Phone launch request failed', { peerId, gameId, error: message.slice(0, 160) });
          return { ok: false, error: /not in your verified library/i.test(message) ? 'game_not_found' : 'launch_failed' };
        }
      },
      log: (level, message, detail) => { void log(level, message, detail); },
      onSessionOpen: (peerId, sessionId) => { void hostSessions?.open(peerId, sessionId); },
      onSignal: message => { void hostSessions?.signal(message); },
      onSessionState: (state, peerId, sessionId) => { void hostSessions?.sessionState(state, peerId, sessionId); }
    });
    if (outside) {
      outsideTunnel = new OutsideTunnel(outside, { localPort: () => networkService?.status().port ?? null, log: (event, detail) => { void log('INFO', event, detail); } });
      outsideTunnel.start();
    }
    // Direct route (no server): ask the router to open the signaling port. Skipped when a relay code or a manual address is set.
    if (!outside && !(process.env.FORGE_PUBLIC_HOST ?? '').trim()) {
      let duckdns: { name: string; token: string } | null = null;
      try {
        // Optional free DuckDNS name so the address survives the provider changing the home IP. File content: name:token
        const raw = (await readFile(path.join(app.getPath('userData'), 'duckdns.txt'), 'utf8').catch(() => '')).trim();
        const m = /^([a-z0-9-]{1,63}):([a-f0-9-]{16,64})$/i.exec(raw);
        if (m) duckdns = { name: m[1]!, token: m[2]! };
      } catch { /* optional */ }
      directAccess = new DirectAccess({
        localPort: () => networkService?.status().port ?? null,
        lanAddresses: () => lanAddresses(),
        duckdns,
        log: (event, detail) => { void log('INFO', event, detail); }
      });
    }
    // The LAN port stays closed until a device is paired or the user opens pairing.
    if ((await networkService.listDevices()).length > 0) {
      void networkService.start().then(() => directAccess?.start()).catch(error => log('WARN', 'Signaling server did not start', { error: String(error) }));
    }
    await log('INFO', 'Host identity ready', { deviceId: hostDeviceId });
  } catch (error) {
    await log('ERROR', 'Host identity failed', { error: String(error) });
    throw error;
  }
  try {
    const orbitDir = path.join(app.getPath('userData'), 'orbit');
    const enabled = await loadOrbitKeys(orbitDir);
    const aliases = await loadOrbitAliases(path.join(orbitDir, 'aliases.json'));
    if (Object.keys(aliases).length) (await import('./orbit/orbit-lib.mjs')).setAliases(aliases);
    await log('INFO', 'FORGE library metadata service ready', { extraSources: enabled, aliases: Object.keys(aliases).length });
  } catch (error) {
    await log('WARN', 'FORGE library metadata setup failed', { error: String(error) });
  }

  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  ipcMain.handle('config:get', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    return config;
  });

  ipcMain.handle('config:set', async (event, value: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    return serializeConfigMutation(async () => commitConfig(mergeConfigPatch(config, value)));
  });

  // Backward compatibility for the restored V1 renderer's window.forge.settings API.
  ipcMain.handle('settings:ui:get-all', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    return legacyUiSettings.getAll(config);
  });
  ipcMain.handle('settings:ui:set-all', async (event, raw: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const values = sanitizeLegacyUiSettings(raw);
    return serializeConfigMutation(async () => {
      const updated = await commitConfig(mergeConfigPatch(config, nativeConfigPatchFromLegacy(values)));
      await legacyUiSettings.setAll(values);
      return { ok: true, settings: await legacyUiSettings.getAll(updated) };
    });
  });

  ipcMain.handle('settings:capabilities', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    return {
      platform: process.platform,
      packaged: app.isPackaged,
      startupSupported: process.platform === 'win32' && app.isPackaged,
      startupWarning: startupPreferenceWarning,
      storagePath: path.join(app.getPath('userData'), 'config.json')
    };
  });

  ipcMain.handle('settings:export', async (event) => {
    if (!isTrustedSender(event) || !mainWindow) throw new Error('Unauthorized IPC request');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export FORGE settings',
      defaultPath: path.join(app.getPath('documents'), 'FORGE-settings.json'),
      filters: [{ name: 'FORGE settings', extensions: ['json'] }]
    });
    if (result.canceled || !result.filePath) return { cancelled: true };
    const payload = {
      app: 'FORGE',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      config
    };
    await writeFile(result.filePath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    return { cancelled: false, fileName: path.basename(result.filePath) };
  });

  ipcMain.handle('settings:import', async (event) => {
    if (!isTrustedSender(event) || !mainWindow) throw new Error('Unauthorized IPC request');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import FORGE settings',
      properties: ['openFile'],
      filters: [{ name: 'FORGE settings', extensions: ['json'] }]
    });
    const [filePath] = result.filePaths;
    if (result.canceled || !filePath) return { cancelled: true };
    const info = await stat(filePath);
    if (!info.isFile() || info.size > 512 * 1024) throw new Error('Settings file is invalid or too large (maximum 512 KB).');
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(filePath, 'utf8'));
    } catch {
      throw new Error('The selected settings file is not valid JSON. Your current settings were not changed.');
    }
    let candidate: unknown = parsed;
    if (isRecord(parsed) && parsed.app === 'FORGE') {
      if (parsed.schemaVersion !== 1 || !isRecord(parsed.config) || (parsed.config.version !== 2 && parsed.config.version !== 3 && parsed.config.version !== 4)) {
        throw new Error('Unsupported FORGE settings file version.');
      }
      candidate = parsed.config;
    } else if (!isRecord(parsed) || (parsed.version !== 2 && parsed.version !== 3 && parsed.version !== 4)) {
      throw new Error('Choose a valid FORGE settings backup.');
    }
    if (!isRecord(candidate)) throw new Error('Settings file contents are invalid.');
    const normalized = normalize(candidate);
    const saved = await serializeConfigMutation(async () => commitConfig(normalized));
    return { cancelled: false, config: saved };
  });

  ipcMain.handle('settings:reset', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const defaults = normalize(DEFAULT_CONFIG);
    return serializeConfigMutation(async () => commitConfig(defaults));
  });

  // Restart the app (used after a patch is applied).
  ipcMain.handle('app:restart', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    app.relaunch();
    app.quit();
    return true;
  });

  ipcMain.handle('library:launch', async (event, id: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof id !== 'string' || !/^game_[a-f0-9]{24}$/.test(id)) throw new Error('Invalid game ID');
    const game = await library.launch(id);
    return publicGame(game);
  });

  ipcMain.handle('library:refresh-presentation', async (event, id: unknown, force: unknown = false) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof id !== 'string' || !/^game_[a-f0-9]{24}$/.test(id)) throw new Error('Invalid game ID');
    if (force !== undefined && typeof force !== 'boolean') throw new Error('Invalid refresh option');
    const outcome = await library.refreshPresentation(id, force === true);
    return { status: outcome.status, game: outcome.game ? publicGame(outcome.game) : undefined };
  });

  ipcMain.handle('library:requirements', async (event, id: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof id !== 'string' || !/^game_[a-f0-9]{24}$/.test(id)) throw new Error('Invalid game ID');
    const result = await library.refreshRequirements(id);
    return { status: result.status, game: result.game ? publicGame(result.game) : undefined };
  });

  ipcMain.handle('library:process-state', async (event, id: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof id !== 'string' || !/^game_[a-f0-9]{24}$/.test(id)) throw new Error('Invalid game ID');
    return library.gameProcessState(id);
  });

  ipcMain.handle('library:list', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    await library.init();
    return library.list().map(publicGame);
  });

  ipcMain.handle('library:add-dialog', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'], filters: [{ name: 'Windows games', extensions: ['exe'] }] });
    if (result.canceled || !result.filePaths[0]) return { status: 'cancelled', candidates: [], reasons: [] };
    const outcome = await library.addExecutable(result.filePaths[0]);
    return { ...outcome, game: outcome.game ? publicGame(outcome.game) : undefined };
  });

  ipcMain.handle('library:select-candidate', async (event, pendingId: unknown, index: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof pendingId !== 'string' || !/^game_[a-f0-9]{24}$/.test(pendingId) || typeof index !== 'number') throw new Error('Invalid metadata selection');
    const outcome = await library.selectCandidate(pendingId, index);
    return { ...outcome, game: outcome.game ? publicGame(outcome.game) : undefined };
  });

  // ---- FORGE ORBIT add-game flow: pick .exe -> live background search while typing -> pick 1 of 3 -> load the rest
  const PENDING_ID = /^game_[a-f0-9]{24}$/;

  ipcMain.handle('library:begin-add', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'], filters: [{ name: 'Windows games', extensions: ['exe'] }] });
    if (result.canceled || !result.filePaths[0]) return { status: 'cancelled' };
    const begun = await library.beginAdd(result.filePaths[0]);
    if (begun.status === 'exists') return { status: 'exists', game: publicGame(begun.game) };
    orbit.openSession(begun.pendingId);
    void loadDefaultOrbitApi().catch(() => undefined); // warm up the Orbit library so the first search starts instantly
    return { status: 'ready', pendingId: begun.pendingId, suggestedName: begun.suggestedName, exeFile: begun.exeFile, executableInfo: begun.executableInfo };
  });

  ipcMain.handle('orbit:search', async (event, pendingId: unknown, query: unknown, requestId: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof pendingId !== 'string' || !PENDING_ID.test(pendingId) || typeof query !== 'string' || query.length > ORBIT_MAX_QUERY * 2 || typeof requestId !== 'number') throw new Error('Invalid search request');
    if (!library.hasAdd(pendingId)) return { status: 'unknown-session' };
    return orbit.search(pendingId, query, requestId);
  });

  ipcMain.handle('orbit:choose', async (event, pendingId: unknown, requestId: unknown, index: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof pendingId !== 'string' || !PENDING_ID.test(pendingId) || typeof requestId !== 'number' || typeof index !== 'number') throw new Error('Invalid selection');
    if (!library.hasAdd(pendingId)) return { status: 'rejected', reasons: ['This add-game session expired. Start again.'] };
    const sender = event.sender;
    const loaded = await orbit.loadSelection(pendingId, requestId, index, (stage, detail) => {
      if (!sender.isDestroyed()) sender.send('orbit:progress', { pendingId, stage, detail: detail ?? null });
    });
    if (loaded.status !== 'loaded') return { status: 'rejected', reasons: loaded.reasons };
    pendingOrbitLoads.delete(pendingId);
    pendingOrbitLoads.set(pendingId, loaded.loaded);
    while (pendingOrbitLoads.size > 5) {
      const oldest = pendingOrbitLoads.keys().next().value;
      if (oldest) pendingOrbitLoads.delete(oldest);
    }
    const mimeFor = (ext: string) => ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const coverChoices = loaded.loaded.coverChoices.map((choice, choiceIndex) => ({
      index: choiceIndex,
      preview: `data:${mimeFor(choice.ext)};base64,${Buffer.from(choice.bytes).toString('base64')}`,
      width: choice.width,
      height: choice.height,
      source: choice.source,
      orientation: choice.orientation,
      fullQuality: choice.fullQuality
    }));
    return {
      status: 'loaded',
      title: loaded.loaded.title,
      provider: loaded.loaded.provider,
      coverChoices,
      notices: loaded.loaded.notices
    };
  });

  ipcMain.handle('orbit:commit', async (event, pendingId: unknown, coverIndex: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof pendingId !== 'string' || !PENDING_ID.test(pendingId) || !(coverIndex === null || (typeof coverIndex === 'number' && Number.isSafeInteger(coverIndex)))) throw new Error('Invalid artwork selection');
    if (!library.hasAdd(pendingId)) return { status: 'rejected', reasons: ['This add-game session expired. Start again.'] };
    const staged = pendingOrbitLoads.get(pendingId);
    if (!staged) return { status: 'rejected', reasons: ['The artwork selection expired. Select the game again.'] };
    let cover: OrbitLoaded['cover'] = null;
    if (coverIndex !== null) {
      if (coverIndex < 0 || coverIndex >= staged.coverChoices.length) throw new Error('Invalid artwork selection');
      const choice = staged.coverChoices[coverIndex];
      cover = { bytes: choice.bytes, ext: choice.ext, width: choice.width, height: choice.height, source: choice.source, fullQuality: choice.fullQuality };
    }
    if (!event.sender.isDestroyed()) event.sender.send('orbit:progress', { pendingId, stage: 'saving', detail: null });
    const committed = await library.commitOrbit(pendingId, { ...staged, cover, coverChoices: [] });
    if (committed.status !== 'accepted') return { status: 'rejected', reasons: committed.reasons };
    pendingOrbitLoads.delete(pendingId);
    orbit.closeSession(pendingId);
    return { status: 'accepted', game: publicGame(committed.game), notices: staged.notices };
  });

  ipcMain.handle('orbit:cancel', async (event, pendingId: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof pendingId !== 'string' || !PENDING_ID.test(pendingId)) return false;
    orbit.closeSession(pendingId);
    pendingOrbitLoads.delete(pendingId);
    library.discardAdd(pendingId);
    return true;
  });

  ipcMain.handle('library:remove', async (event, id: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof id !== 'string') throw new Error('Invalid game ID');
    return library.remove(id);
  });

  ipcMain.handle('library:pin', async (event, id: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof id !== 'string') throw new Error('Invalid game ID');
    const game = await library.pin(id);
    return game ? publicGame(game) : null;
  });

  ipcMain.handle('library:mark-played', async (event, id: unknown, deltaSeconds: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof id !== 'string') throw new Error('Invalid game ID');
    const delta = typeof deltaSeconds === 'number' && Number.isFinite(deltaSeconds) ? deltaSeconds : 0;
    const game = await library.markPlayed(id, delta);
    return game ? publicGame(game) : null;
  });

  ipcMain.handle('devices:list', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    return networkService ? networkService.listDevices() : [];
  });

  ipcMain.handle('devices:revoke', async (event, deviceId: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (typeof deviceId !== 'string' || !/^[a-f0-9]{32}$/.test(deviceId)) throw new Error('Invalid device ID');
    return networkService ? networkService.revokeDevice(deviceId) : false;
  });

  ipcMain.handle('pairing:open', async (event) => {
    // Pairing is an expected user action that may fail because of firewall, port,
    // TLS or network conditions. Return a structured result rather than letting
    // Electron turn ordinary failures into a generic "Error invoking remote method".
    if (!isTrustedSender(event)) return { ok: false, error: 'The FORGE window is not ready to open pairing. Reopen the Remote Play page and retry.' };
    try {
      if (!networkService) throw new Error('Remote Play is still initializing. Wait a few seconds and try again.');
      // Direct route: the signaling port has to be open first; then check the router so the pairing link can carry the outside address.
      let awayStatus: { state: string; message: string; address: string | null } | null = null;
      if (directAccess) {
        await networkService.start();
        directAccess.start();
        void directAccess.refresh();
        const status = await directAccess.settled(12_000);
        awayStatus = { state: status.state, message: status.message, address: status.address };
      }
      const info = await networkService.openPairing(25_000);
      return { ok: true, info: { ...info, awayStatus } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await log('WARN', 'Pairing request could not be completed', { error: message.slice(0, 240) }).catch(() => undefined);
      return { ok: false, error: message.slice(0, 240) };
    }
  });

  ipcMain.handle('pairing:status', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (!networkService) return { running: false, hostDeviceId: hostDeviceId, pairingOpen: false, pairingExpiresAt: null, addresses: [], port: null, fingerprint256: null, hostConnected: false, error: null };
    return {
      ...networkService.status(),
      pairedCount: (await networkService.listDevices()).length,
      phoneOnline: networkService.phoneOnline(),
      streaming: hostSessions?.getState() === 'connected',
      sessionState: hostSessions?.getState() ?? 'idle'
    };
  });

  // "Start streaming" on the PC screen. The phone is the one that opens a session, so this makes the PC ready:
  // it opens the signaling service (the same one pairing uses) and then waits for the phone. It never fakes a stream.
  ipcMain.handle('stream:start', async (event) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'The FORGE window is not ready. Reopen it and try again.' };
    try {
      if (!networkService) throw new Error('Remote Play is still starting. Wait a few seconds and try again.');
      if ((await networkService.listDevices()).length === 0) return { ok: false, error: 'no_paired_device' };
      await networkService.start();
      directAccess?.start();
      await log('INFO', 'Host ready for streaming (started from the PC screen)');
      return { ok: true, running: networkService.running, sessionState: hostSessions?.getState() ?? 'idle' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await log('WARN', 'Start streaming could not be completed', { error: message.slice(0, 240) }).catch(() => undefined);
      return { ok: false, error: message.slice(0, 240) };
    }
  });

  // Ends the stream that is running right now. The phone is told why (the PC sends session.close with a reason).
  ipcMain.handle('stream:stop', async (event) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'The FORGE window is not ready. Reopen it and try again.' };
    try {
      await hostSessions?.close('stopped_on_pc');
      await log('INFO', 'Stream stopped from the PC screen');
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 240) };
    }
  });

  ipcMain.handle('keymap:get', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    return keyMapResponse(keyMapStore.snapshot());
  });
  ipcMain.handle('keymap:set-mode', async (event, mode: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (mode !== 'off' && mode !== 'keyboard' && mode !== 'controller') throw new Error('Invalid key mapping mode');
    const state = await keyMapStore.setMode(mode);
    applyCurrentKeyMap();
    return keyMapResponse(state);
  });
  ipcMain.handle('keymap:set-active', async (event, id: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const state = await keyMapStore.setActiveProfile(String(id));
    applyCurrentKeyMap();
    return keyMapResponse(state);
  });
  ipcMain.handle('keymap:save-profile', async (event, profile: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const state = await keyMapStore.upsertProfile(profile);
    applyCurrentKeyMap();
    return keyMapResponse(state);
  });
  ipcMain.handle('keymap:reset-profile', async (event, id: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const state = await keyMapStore.resetProfile(String(id));
    applyCurrentKeyMap();
    return keyMapResponse(state);
  });

  ipcMain.handle('app:version', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    return app.getVersion();
  });

  ipcMain.handle('window:minimize', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    mainWindow?.minimize();
  });
  ipcMain.handle('window:maximize', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    mainWindow?.close();
  });
  ipcMain.handle('window:is-maximized', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized());
  });

  const updateSettingsDir = () => path.join(app.getPath('userData'), 'update');
  const releaseScript = (name: string) => path.join(__dirname, 'release', name);
  const notInstalledReason = 'Updates only work in the installed FORGE app.';

  ipcMain.handle('update:check', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const settings = await loadUpdateSettings(updateSettingsDir());
    if (!isUpdateConfigured(settings)) return { available: false, manifest: null, reason: 'Update service not configured' };
    return checkUpdate(app.getVersion(), settings.manifestUrl, settings.publicKeyB64);
  });

  ipcMain.handle('update:get-settings', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const settings = await loadUpdateSettings(updateSettingsDir());
    const envLocked = Boolean(process.env.FORGE_UPDATE_MANIFEST_URL || process.env.FORGE_UPDATE_PUBLIC_KEY_B64);
    return {
      manifestUrl: settings.manifestUrl,
      publicKeyConfigured: Boolean(settings.publicKeyB64),
      configured: isUpdateConfigured(settings),
      envLocked,
      packaged: app.isPackaged
    };
  });

  ipcMain.handle('update:set-settings', async (event, raw: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (process.env.FORGE_UPDATE_MANIFEST_URL || process.env.FORGE_UPDATE_PUBLIC_KEY_B64) {
      throw new Error('Update settings are locked by environment variables on this install.');
    }
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const saved = await saveUpdateSettings(updateSettingsDir(), {
      manifestUrl: typeof body.manifestUrl === 'string' ? body.manifestUrl : undefined,
      publicKeyB64: typeof body.publicKeyB64 === 'string' ? body.publicKeyB64 : undefined
    });
    return { configured: isUpdateConfigured(saved), manifestUrl: saved.manifestUrl, publicKeyConfigured: Boolean(saved.publicKeyB64) };
  });

  ipcMain.handle('system:stats', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const [gpu, session] = await Promise.all([readGpuTelemetry(), Promise.resolve(hostSessions?.getTelemetry() ?? null)]);
    return { ...readStats(), gpuPercent: gpu.gpuPercent, gpuMemoryUsedMb: gpu.gpuMemoryUsedMb, gpuSource: gpu.source, gpuVendorSupport: gpu.vendorSupport, ...(session ?? {}) };
  });

  ipcMain.handle('diagnostics:export', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const { buildDiagnosticsBundle } = await import('./performance/diagnostics-export.js');
    const logPath = getLogFilePath();
    let logText = '';
    if (logPath) {
      try {
        const handle = await open(logPath, 'r');
        try {
          const { size } = await handle.stat();
          const tail = Buffer.alloc(Math.min(512 * 1024, size));
          if (tail.length) await handle.read(tail, 0, tail.length, Math.max(0, size - tail.length));
          logText = tail.toString('utf8');
        } finally { await handle.close(); }
      } catch { logText = ''; }
    }
    const stats = readStats();
    const gpu = await readGpuTelemetry();
    let safeIceServers: Array<{ urls: string | string[] }> = [];
    try { safeIceServers = readIceConfig().iceServers; } catch { /* Invalid environment config is not exported. */ }
    const iceUrls = safeIceServers.flatMap(server => Array.isArray(server.urls) ? server.urls : [server.urls]);
    const bundle = buildDiagnosticsBundle({
      generatedAt: new Date().toISOString(),
      appVersion: app.getVersion(), platform: process.platform, arch: process.arch,
      nodeVersion: process.versions.node, electronVersion: process.versions.electron,
      osRelease: osRelease(),
      appPackaged: app.isPackaged,
      stats: { cpuPercent: stats.cpuPercent, ramPercent: stats.ramPercent, cpuThreads: stats.cpuThreads, ramTotalGb: stats.ramTotalGb },
      gpu: { status: gpu.status, source: gpu.source, vendorSupport: gpu.vendorSupport },
      stream: { hostSessionState: hostSessions?.getState() ?? 'idle', encoderPreference: config.streaming.encoder, qualityPreset: config.qualityPreset },
      network: {
        stunConfigured: iceUrls.some(url => /^stuns?:/i.test(url)),
        turnConfigured: iceUrls.some(url => /^turns?:/i.test(url)),
        remoteAccessEnabled: Boolean(config.remoteAccess)
      },
      logs: logText
    });
    const pick = await dialog.showSaveDialog(mainWindow!, {
      title: 'Save redacted FORGE diagnostics',
      defaultPath: path.join(app.getPath('documents'), `FORGE-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`),
      filters: [{ name: 'JSON diagnostics', extensions: ['json'] }]
    });
    if (pick.canceled || !pick.filePath) return { status: 'cancelled' };
    await writeFile(pick.filePath, JSON.stringify(bundle, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { await chmod(pick.filePath, 0o600); } catch { /* Best effort on filesystems without POSIX mode bits. */ }
    await log('INFO', 'Redacted diagnostics bundle exported');
    return { status: 'saved' };
  });

  // ---- Patch installer: choose a patch zip -> verified preview -> apply (app restarts) / roll back the last patch ----
  const patchLayout = () => (app.isPackaged ? 'installed' as const : 'source' as const);
  const patchTargetRoot = () => (app.isPackaged ? path.dirname(process.execPath) : app.getAppPath());
  const patchRunnerSource = () => path.join(__dirname, 'patch-installer', 'apply-patch-runner.mjs');
  const patchLaunchEnv = (): LaunchEnv => ({
    userData: app.getPath('userData'), targetRoot: patchTargetRoot(), layout: patchLayout(), currentVersion: app.getVersion(), parentPid: process.pid,
    relaunch: app.isPackaged
      ? { command: process.execPath, args: [], cwd: path.dirname(process.execPath) }
      : { command: process.execPath, args: [app.getAppPath()], cwd: app.getAppPath() },
    runnerSource: patchRunnerSource(), execPath: process.execPath
  });
  const stagedPatches = new Map<string, StagedPatch>();
  const patchUnavailable = (): string | null => {
    if (process.env.PORTABLE_EXECUTABLE_FILE) return 'This is the portable FORGE build, which unpacks itself on every start. Patch the installed version, or replace the portable file.';
    return null;
  };
  const quitForPatch = (note: string) => {
    shutdownRequested = true;
    void lifecycle.shutdown(async () => {
      await library.flushActivePlaytime();
      await hostSessions?.close('shutdown');
      await inputManager?.reset();
      await networkService?.stop();
      await log('INFO', note);
    }).then(() => app.exit(0));
  };

  ipcMain.handle('patch:status', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const paths = patchPaths(app.getPath('userData'));
    const candidate = await rollbackCandidate(paths);
    return {
      available: !patchUnavailable(), reason: patchUnavailable(), version: app.getVersion(), layout: patchLayout(),
      canRollback: Boolean(candidate), rollbackFrom: candidate?.toVersion ?? null, rollbackTo: candidate?.fromVersion ?? null,
      history: (await readHistory(paths)).slice(-5).reverse().map(h => ({ fromVersion: h.fromVersion, toVersion: h.toVersion, appliedAt: h.appliedAt, rolledBack: h.rolledBack }))
    };
  });

  ipcMain.handle('patch:last-result', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    return takeLastResult(patchPaths(app.getPath('userData')));
  });

  ipcMain.handle('patch:choose', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const blocked = patchUnavailable();
    if (blocked) return { status: 'unavailable', reason: blocked };
    const pick = await dialog.showOpenDialog(mainWindow!, { title: 'Choose a FORGE patch (.zip)', properties: ['openFile'], filters: [{ name: 'FORGE patch', extensions: ['zip'] }] });
    if (pick.canceled || !pick.filePaths[0]) return { status: 'cancelled' };
    const paths = patchPaths(app.getPath('userData'));
    for (const old of stagedPatches.values()) await rm(old.dir, { recursive: true, force: true }).catch(() => undefined);
    stagedPatches.clear();
    await pruneOldStaging(paths);
    try {
      const settings = await loadUpdateSettings(updateSettingsDir());
      const staged = await inspectPatchZip(pick.filePaths[0], { layout: patchLayout(), currentVersion: app.getVersion(), publicKeyB64: settings.publicKeyB64, stagingRoot: paths.staging });
      stagedPatches.set(staged.id, staged);
      await log('INFO', 'Patch verified', { version: staged.manifest.version, signature: staged.signature, files: staged.manifest.files.length });
      return { status: 'ready', preview: toPreview(staged, app.getVersion()) };
    } catch (error) {
      await log('WARN', 'Patch rejected', { reason: error instanceof Error ? error.message : String(error) });
      return { status: 'rejected', reason: error instanceof Error ? error.message : 'That patch cannot be used.' };
    }
  });

  ipcMain.handle('patch:apply', async (event, id: unknown, acceptUnsigned: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const blocked = patchUnavailable();
    if (blocked) return { status: 'unavailable', reason: blocked };
    const staged = typeof id === 'string' ? stagedPatches.get(id) : undefined;
    if (!staged) return { status: 'rejected', reason: 'Choose the patch again; the verified copy is no longer available.' };
    if (staged.signature !== 'verified' && acceptUnsigned !== true) return { status: 'rejected', reason: 'This patch is not signed. Tick the box to confirm you trust where it came from.' };
    stagedPatches.delete(staged.id);
    try { await launchApply(patchLaunchEnv(), staged); } catch (error) {
      return { status: 'rejected', reason: `Could not start the patcher: ${error instanceof Error ? error.message : String(error)}` };
    }
    quitForPatch('Patch runner launched');
    return { status: 'started', version: staged.manifest.version };
  });

  ipcMain.handle('patch:rollback', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    const blocked = patchUnavailable();
    if (blocked) return { status: 'unavailable', reason: blocked };
    const candidate = await rollbackCandidate(patchPaths(app.getPath('userData')));
    if (!candidate) return { status: 'rejected', reason: 'There is no patch to roll back.' };
    try { await launchRollback(patchLaunchEnv(), candidate); } catch (error) {
      return { status: 'rejected', reason: `Could not start the patcher: ${error instanceof Error ? error.message : String(error)}` };
    }
    quitForPatch('Patch rollback launched');
    return { status: 'started', version: candidate.fromVersion };
  });

  ipcMain.handle('update:stage', async (event, rawManifest: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
    if (!app.isPackaged) throw new Error(notInstalledReason);
    const manifest: UpdateManifest = validateManifest(rawManifest);
    const settings = await loadUpdateSettings(updateSettingsDir());
    if (!(settings.publicKeyB64 ? verifyManifestSignature(manifest, settings.publicKeyB64) : verifyManifestSignature(manifest))) throw new Error('Invalid update signature');
    if (compareVersions(manifest.version, app.getVersion()) <= 0) throw new Error('Update is not newer than the installed version');
    const packagePath = await downloadAndStage(manifest);
    const scriptPath = await stageUpdaterScript(releaseScript('apply-update.ps1'));
    launchExternalUpdater({ packagePath, installDir: path.dirname(process.execPath), currentPid: process.pid, expectedSha256: manifest.sha256, version: manifest.version, scriptPath });
    shutdownRequested = true;
    void lifecycle.shutdown(async () => {
      await library.flushActivePlaytime();
      await log('INFO', 'External updater launched', { version: manifest.version });
    }).then(() => app.exit(0));
    return { staged: true, version: manifest.version };
  });

  // Built-in streaming engine: FORGE starts Sunshine hidden, keeps its game list in step with the library, and passes on pairing PINs.
  {
    const loginStore = createLoginStore();
    const bundled = process.resourcesPath ? path.join(process.resourcesPath, 'sunshine', 'sunshine.exe') : '';
    const dev = path.join(app.getAppPath(), 'vendor', 'sunshine', 'sunshine.exe');
    const manager = new SunshineManager({
      exeCandidates: [bundled, dev].filter(Boolean),
      dataDir: path.join(app.getPath('userData'), 'engine'),
      loginStore,
      displayName: config.profileName,
      openRouterPorts: config.remoteAccess,
      log: (event, fields) => { void log('INFO', event, fields); }
    });
    engineService = new EngineService(manager, () => loginStore.load());
    const syncLibrary = async () => engineService!.syncGames(library.list().map(g => ({ name: g.name, exePath: g.exePath })));
    void engineService.start()
      .then(state => { if (state === 'running') return syncLibrary().then(r => log('INFO', 'Engine game list synced', { added: r.added.length, failed: r.failed.length })); return undefined; })
      .catch(error => log('WARN', 'Streaming engine did not start', { error: String(error).slice(0, 240) }));

    ipcMain.handle('engine:status', async (event) => {
      if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
      return engineService!.summary();
    });
    ipcMain.handle('engine:sync', async (event) => {
      if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
      try { return { ok: true, result: await syncLibrary() }; } catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error).slice(0, 200) }; }
    });
    ipcMain.handle('engine:pin', async (event, pin: unknown, deviceName: unknown) => {
      if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
      if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) return { ok: false, error: 'The PIN is 4 digits' };
      try { return { ok: await engineService!.submitPin(pin, typeof deviceName === 'string' ? deviceName : 'Phone') }; } catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error).slice(0, 200) }; }
    });
    /** Ordered addresses the phone should try: home first, then a private network, then the internet address. */
    ipcMain.handle('engine:routes', async (event, phoneIp: unknown) => {
      if (!isTrustedSender(event)) throw new Error('Unauthorized IPC request');
      const lan: PcAddress[] = [];
      for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) lan.push({ address: a.address, netmask: a.netmask });
      return planRoutes({ lan, publicAddress: directAccess?.status().address ?? null }, typeof phoneIp === 'string' ? phoneIp : null);
    });
  }

  mainWindow = createWindow();
  lifecycle.markRunning();
  await log('INFO', 'FORGE Host started', { version: app.getVersion() });
}

app.on('before-quit', (event) => {
  if (shutdownRequested) return;
  shutdownRequested = true;
  event.preventDefault();
  void lifecycle.shutdown(async () => {
    await library.flushActivePlaytime();
    await hostSessions?.close('shutdown');
    await inputManager?.reset();
    await networkService?.stop();
    try { outsideTunnel?.stop(); } catch { /* already stopped */ }
    try { await directAccess?.stop(); } catch { /* the router entry also expires by itself */ }
    try { await engineService?.stop(); } catch { /* the engine also ends with FORGE */ }
    await log('INFO', 'FORGE Host shutting down');
    try { mainWindow?.destroy(); } catch { /* already gone */ }
    mainWindow = null;
  }).then(() => app.exit(0)).catch(async (error) => {
    await log('ERROR', 'Shutdown failed', { error: String(error) });
    app.exit(1);
  });
});

void bootstrap().catch(async (error) => {
  try { await initLogger(); } catch { /* logger may be unavailable during early failure */ }
  await log('ERROR', 'Fatal startup error', { error: String(error) });
  app.exit(1);
});

export { config, normalize };
