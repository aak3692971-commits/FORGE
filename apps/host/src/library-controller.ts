import { createPendingGame, commitVerifiedGame, togglePinned, updatePlayState, type GameRecord } from './library.js';
import { acceptanceGate, detectCoverMime, normalizeTitle, resolveMetadata, type MetadataProvider } from './metadata.js';
import { loadLibrary, removeCover, removeGameLogo, removeScreenshots, saveCover, saveGameLogo, saveLibrary, saveScreenshots } from './library-store.js';
import { ORBIT_COVER_MAX_BYTES, loadDefaultOrbitApi, type OrbitLoaded } from './orbit/orbit-search.js';
import { enhanceArtwork, type ArtworkMime } from './orbit/artwork-enhancer.js';
import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { inspectExecutable, suggestExecutableGameName } from './executable-info.js';

const PENDING_TTL_MS = 5 * 60 * 1000;
const PENDING_MAX = 20;
const ADD_TTL_MS = 10 * 60 * 1000;

export class LibraryController {
  private games: GameRecord[] = [];
  private loaded = false;
  private launchedProcesses = new Map<string, {
    pid: number;
    startedAt: number;
    creditedSeconds: number;
    timer: ReturnType<typeof setInterval>;
    pendingSave: Promise<void>;
    ending: boolean;
  }>();
  private pendingLaunches = new Set<string>();
  private playWriteQueue: Promise<void> = Promise.resolve();
  private presentationAttempts = new Map<string, number>();
  private presentationForceAttempts = new Map<string, number>();
  private pending = new Map<string, { game: GameRecord; candidates: Awaited<ReturnType<typeof resolveMetadata>>['candidates']; createdAt: number }>();

  /** Executables the user picked and that are waiting for the FORGE ORBIT match (not in the library yet). */
  private adds = new Map<string, { game: GameRecord; createdAt: number }>();

  private changeListeners = new Set<() => void>();

  constructor(private readonly providers: MetadataProvider[]) {}

  /** Called after the game list (add, remove, pin, metadata, cover) is saved. Not called for playtime-only saves. */
  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => { this.changeListeners.delete(listener); };
  }

  private async persist(games: GameRecord[] = this.games): Promise<void> {
    await this.persist(games);
    for (const listener of this.changeListeners) { try { listener(); } catch { /* a listener must never break saving */ } }
  }

  private purgeAdds(now = Date.now()): void {
    for (const [id, entry] of this.adds) if (now - entry.createdAt > ADD_TTL_MS) this.adds.delete(id);
    while (this.adds.size > PENDING_MAX) {
      const oldest = [...this.adds.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
      if (!oldest) break;
      this.adds.delete(oldest[0]);
    }
  }

  private purgePending(now = Date.now()): void {
    for (const [id, entry] of this.pending) {
      if (now - entry.createdAt > PENDING_TTL_MS) this.pending.delete(id);
    }
    while (this.pending.size > PENDING_MAX) {
      const oldest = [...this.pending.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
      if (!oldest) break;
      this.pending.delete(oldest[0]);
    }
  }

  async init(): Promise<void> {
    if (!this.loaded) { this.games = await loadLibrary(); this.loaded = true; }
  }

  list(): GameRecord[] { return this.games.filter(g => g.status === 'verified').map(g => ({ ...g })); }

  async addExecutable(exePath: string): Promise<{status: 'accepted'|'ambiguous'|'rejected'; game?: GameRecord; pendingId?: string; candidates: unknown[]; reasons: string[]}> {
    await this.init();
    const safePath = exePath.trim().toLowerCase();
    const existing = this.games.find(game => game.exePath.trim().toLowerCase() === safePath);
    if (existing) return { status: 'accepted', game: existing, candidates: [], reasons: ['already in library'] };
    const pending = createPendingGame(exePath, new Date(), await inspectExecutable(exePath));
    const result = await resolveMetadata(pending.name, this.providers);
    if (result.status === 'ambiguous') {
      this.purgePending();
      this.pending.set(pending.id, { game: pending, candidates: result.candidates, createdAt: Date.now() });
      return { status: 'ambiguous', pendingId: pending.id, candidates: result.candidates.map(({cover: _cover, ...candidate}) => candidate), reasons: result.reasons };
    }
    if (result.status !== 'accepted' || !result.selected) {
      return { status: 'rejected', candidates: result.candidates.map(({cover: _cover, ...candidate}) => candidate), reasons: result.reasons };
    }
    return await this.commitCandidate(pending, result.selected);
  }

  /** Step 1 of the ORBIT add flow: remember the picked .exe (nothing is saved yet). */
  async beginAdd(exePath: string): Promise<{ status: 'exists'; game: GameRecord } | { status: 'ready'; pendingId: string; suggestedName: string; exeFile: string; executableInfo?: GameRecord['executableInfo'] }> {
    await this.init();
    this.purgeAdds();
    const pending = createPendingGame(exePath, new Date(), await inspectExecutable(exePath));
    const safePath = pending.exePath.toLowerCase();
    const existing = this.games.find(game => game.exePath.trim().toLowerCase() === safePath);
    if (existing) return { status: 'exists', game: existing };
    this.adds.set(pending.id, { game: pending, createdAt: Date.now() });
    return { status: 'ready', pendingId: pending.id, suggestedName: pending.name, exeFile: pending.exePath.split(/[\\/]/).pop() || pending.exePath, executableInfo: pending.executableInfo };
  }

  /** Refresh missing requirements for an already-added Steam game (legacy ORBIT records). */
  async refreshRequirements(gameId: string): Promise<{ status: 'ready'|'unavailable'; game?: GameRecord }> {
    await this.init();
    const game = this.games.find(g => g.id === gameId && g.status === 'verified');
    if (!game) return { status: 'unavailable' };
    if (game.metadata?.requirements?.minimum || game.metadata?.requirements?.recommended) return { status: 'ready', game };
    const id = game.metadata?.steamAppId || game.metadata?.sourceUrl?.match(/^https:\/\/store\.steampowered\.com\/app\/([0-9]{1,12})(?:\/|$)/i)?.[1];
    if (!id || !/^[0-9]{1,12}$/.test(id)) return { status: 'unavailable' };
    try {
      const url = new URL('https://store.steampowered.com/api/appdetails');
      url.searchParams.set('appids', id);
      url.searchParams.set('l', 'en');
      url.searchParams.set('cc', 'us');
      const response = await fetch(url, { signal: AbortSignal.timeout(9000), headers: { accept: 'application/json' } });
      if (!response.ok || Number(response.headers.get('content-length') || 0) > 3_000_000) return { status: 'unavailable' };
      const raw = await response.text();
      if (raw.length > 3_000_000) return { status: 'unavailable' };
      const json = JSON.parse(raw) as Record<string, { success?: boolean; data?: { pc_requirements?: { minimum?: string; recommended?: string } } }>;
      const requirements = json[id]?.success ? json[id]?.data?.pc_requirements : undefined;
      const strip = (input: unknown): string => typeof input === 'string' ? input
        .replace(/<\s*br\s*\/?\s*>/gi, '\n').replace(/<\/\s*(?:p|li|div)\s*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/[ \t]+/g, ' ').trim().slice(0, 12000) : '';
      const minimum = strip(requirements?.minimum), recommended = strip(requirements?.recommended);
      if (!minimum && !recommended) return { status: 'unavailable' };
      const previous = game.metadata?.requirements;
      game.metadata!.requirements = { minimum, recommended };
      try { await this.persist(this.games); }
      catch { game.metadata!.requirements = previous; throw new Error('Could not save requirements'); }
      return { status: 'ready', game };
    } catch { return { status: 'unavailable' }; }
  }

  /** Refresh ratings and official title art on older library records without re-importing games. */
  async refreshPresentation(id: string, force = false): Promise<{ status: 'ready' | 'unavailable'; game?: GameRecord }> {
    await this.init();
    const game = this.games.find(g => g.id === id && g.status === 'verified');
    if (!game?.metadata) return { status: 'unavailable' };
    if (game.metadata.logo && game.metadata.ratings?.length) return { status: 'ready', game };
    const steamAppId = game.metadata.steamAppId || game.metadata.sourceUrl?.match(/^https:\/\/store\.steampowered\.com\/app\/([0-9]{1,12})(?:\/|$)/i)?.[1];
    if (steamAppId && !/^[0-9]{1,12}$/.test(steamAppId)) return { status: 'unavailable', game };
    const now = Date.now();
    if (force) {
      const previousForcedAttempt = this.presentationForceAttempts.get(id) ?? 0;
      if (now - previousForcedAttempt < 10_000) return { status: 'unavailable', game };
      this.presentationForceAttempts.set(id, now);
    } else {
      const previousAttempt = this.presentationAttempts.get(id) ?? 0;
      if (now - previousAttempt < 5 * 60_000) return { status: 'unavailable', game };
      this.presentationAttempts.set(id, now);
    }
    try {
      const api = await loadDefaultOrbitApi();
      // Try the selected library title first, then exact names read from the executable's
      // Windows version resource. This helps when a game's EXE and store title differ.
      const executableInfo = game.executableInfo;
      const executableTitle = executableInfo ? suggestExecutableGameName(executableInfo, game.exePath) : undefined;
      const lookupTitles = [...new Set([
        game.metadata.title,
        executableTitle,
        game.name
      ].filter((value): value is string => typeof value === 'string' && value.trim().length >= 2)
        .map(value => value.trim()))].slice(0, 3);
      const verifiedTitleKeys = new Set(lookupTitles.map(normalizeTitle));
      let record: Awaited<ReturnType<typeof api.getGameDetails>>['record'] = null;
      for (const lookupTitle of lookupTitles) {
        const result = await api.getGameDetails(lookupTitle, steamAppId ? { steamAppId } : {});
        const candidate = result.record;
        if (!candidate) continue;
        // Never attach a fuzzy search's rating/art to a different game. A stored Steam ID
        // is authoritative; otherwise the provider's title must match one of our known names.
        const verifiedTitleMatch = verifiedTitleKeys.has(normalizeTitle(candidate.title));
        if (!steamAppId && !verifiedTitleMatch) continue;
        if (!record || (candidate.ratings?.length ?? 0) > (record.ratings?.length ?? 0)) record = candidate;
        if (candidate.ratings?.length) break;
      }
      if (!record) return { status: 'unavailable', game };
      const exactTitleMatch = verifiedTitleKeys.has(normalizeTitle(record.title));
      const previousMetadata = game.metadata;
      const ratings = Array.isArray(record.ratings) && record.ratings.length ? record.ratings : previousMetadata.ratings;
      let logo = previousMetadata.logo;
      if (!logo) {
        const candidates = (record.logoImageCandidates ?? []).filter((url): url is string => typeof url === 'string' && url.startsWith('https://')).slice(0, 4);
        for (const url of candidates) {
          try {
            const img = await api.downloadImage(url);
            if (img.buf.byteLength > 3 * 1024 * 1024 || !['png', 'webp'].includes(img.ext)) continue;
            if (img.width < 140 || img.height < 30 || img.width / Math.max(1, img.height) < 1.15) continue;
            const ext = img.ext as 'png' | 'webp';
            logo = {
              path: await saveGameLogo(game.id, img.buf, ext),
              mime: ext === 'webp' ? 'image/webp' : 'image/png',
              source: /steamstatic|steampowered/i.test(url) ? 'Steam Store' : 'GOG'
            };
            break;
          } catch { /* try another original title art source */ }
        }
      }
      if (logo === previousMetadata.logo && ratings === previousMetadata.ratings) return { status: 'unavailable', game };
      game.metadata = { ...previousMetadata, logo, ratings, ...(record.steamAppId && exactTitleMatch ? { steamAppId: String(record.steamAppId) } : {}) };
      try { await this.persist(this.games); }
      catch (error) { game.metadata = previousMetadata; if (!previousMetadata.logo && logo) await removeGameLogo(game.id).catch(() => undefined); throw error; }
      return { status: 'ready', game };
    } catch {
      return { status: 'unavailable', game };
    }
  }

  hasAdd(pendingId: string): boolean {
    this.purgeAdds();
    return this.adds.has(pendingId);
  }

  discardAdd(pendingId: string): void {
    this.adds.delete(pendingId);
  }

  /** Final step: the user picked one of the 3 ORBIT options and the rest was loaded. Saves everything atomically. */
  async commitOrbit(pendingId: string, loaded: OrbitLoaded): Promise<{ status: 'accepted'; game: GameRecord } | { status: 'rejected'; reasons: string[] }> {
    await this.init();
    this.purgeAdds();
    const entry = this.adds.get(pendingId);
    if (!entry) return { status: 'rejected', reasons: ['This add-game session expired. Start again.'] };
    const pending = entry.game;
    if (!loaded.title.trim()) return { status: 'rejected', reasons: ['The selected match has no title.'] };
    if (this.games.some(g => g.exePath.trim().toLowerCase() === pending.exePath.toLowerCase())) {
      this.adds.delete(pendingId);
      return { status: 'rejected', reasons: ['This executable is already in your library.'] };
    }
    let cover: { path: string; mime: string } | undefined;
    let logo: { path: string; mime: string; source: string } | undefined;
    let shots: Array<{ file: string; mime: string }> = [];
    try {
      if (loaded.cover) {
        const mime: ArtworkMime = loaded.cover.ext === 'png' ? 'image/png' : loaded.cover.ext === 'webp' ? 'image/webp' : 'image/jpeg';
        const artwork = await enhanceArtwork(loaded.cover.bytes, mime, `${pending.id}-cover`);
        cover = { path: await saveCover(pending.id, artwork.bytes, artwork.extension, ORBIT_COVER_MAX_BYTES), mime: artwork.mime };
      }
      if (loaded.logo) {
        const mime = loaded.logo.ext === 'webp' ? 'image/webp' : 'image/png';
        logo = {
          path: await saveGameLogo(pending.id, loaded.logo.bytes, loaded.logo.ext),
          mime, source: loaded.logo.source
        };
      }
      if (loaded.screenshots.length) {
        const preparedShots: Array<{ bytes: Uint8Array; ext: string }> = [];
        for (const [index, shot] of loaded.screenshots.entries()) {
          const mime: ArtworkMime = shot.ext === 'png' ? 'image/png' : shot.ext === 'webp' ? 'image/webp' : 'image/jpeg';
          const artwork = await enhanceArtwork(shot.bytes, mime, `${pending.id}-shot-${index + 1}`);
          preparedShots.push({ bytes: artwork.bytes, ext: artwork.extension });
        }
        shots = await saveScreenshots(pending.id, preparedShots);
      }
      const game = commitVerifiedGame(pending, {
        title: loaded.title,
        description: loaded.description,
        genres: loaded.genres,
        gameType: 'game',
        platform: 'windows',
        provider: loaded.provider,
        sourceUrl: loaded.sourceUrl,
        cover,
        logo,
        releaseDate: loaded.releaseDate || undefined,
        steamAppId: loaded.steamAppId,
        requirements: loaded.requirements,
        ratings: loaded.ratings?.length ? loaded.ratings : undefined,
        shortDescription: loaded.shortDescription || undefined,
        developers: loaded.developers.length ? loaded.developers : undefined,
        publishers: loaded.publishers.length ? loaded.publishers : undefined,
        screenshots: shots.length ? shots : undefined,
        orbit: {
          fetchedAt: loaded.fetchedAt,
          coverWidth: loaded.cover?.width,
          coverHeight: loaded.cover?.height,
          coverSource: loaded.cover?.source,
          coverFullQuality: loaded.cover?.fullQuality,
          notices: loaded.notices.slice(0, 10)
        }
      });
      this.games.push(game);
      try { await this.persist(this.games); }
      catch (error) { this.games = this.games.filter(item => item.id !== game.id); throw error; }
      this.adds.delete(pendingId);
      return { status: 'accepted', game };
    } catch (error) {
      await removeCover(pending.id);
      await removeScreenshots(pending.id);
      throw error;
    }
  }

  async selectCandidate(pendingId: string, index: number): Promise<{status: 'accepted'|'rejected'; game?: GameRecord; candidates: unknown[]; reasons: string[]}> {
    await this.init();
    this.purgePending();
    const pending = this.pending.get(pendingId);
    if (!pending || !Number.isInteger(index) || index < 0 || index >= pending.candidates.length) return { status: 'rejected', candidates: [], reasons: ['invalid or expired metadata selection'] };
    const candidate = pending.candidates[index];
    const result = await this.commitCandidate(pending.game, candidate);
    this.pending.delete(pendingId);
    return { status: result.status === 'accepted' ? 'accepted' : 'rejected', game: result.game, candidates: [], reasons: result.reasons };
  }

  private async commitCandidate(pending: GameRecord, selected: NonNullable<Awaited<ReturnType<typeof resolveMetadata>>['selected']>): Promise<{status: 'accepted'|'rejected'; game?: GameRecord; candidates: unknown[]; reasons: string[]}> {
    const gate = acceptanceGate(selected);
    if (!gate.ok || selected.score < 70) return { status: 'rejected', candidates: [], reasons: gate.reasons.length ? gate.reasons : ['metadata confidence too low'] };
    const detectedMime = detectCoverMime(selected.cover.bytes);
    if (!detectedMime) return { status: 'rejected', candidates: [], reasons: ['cover bytes failed image validation'] };
    const extension = detectedMime === 'image/png' ? 'png' : detectedMime === 'image/webp' ? 'webp' : 'jpg';
    const mime = detectedMime as ArtworkMime;
    const artwork = await enhanceArtwork(selected.cover.bytes, mime, `${pending.id}-cover`);
    const coverPath = await saveCover(pending.id, artwork.bytes, artwork.extension, ORBIT_COVER_MAX_BYTES);
    try {
      const game = commitVerifiedGame(pending, {
        title: selected.title,
        description: selected.description,
        genres: selected.genres,
        gameType: selected.gameType,
        platform: 'windows',
        provider: selected.provider,
        sourceUrl: selected.sourceUrl,
        cover: { path: coverPath, mime: artwork.mime },
        releaseDate: selected.releaseDate
      });
      this.games.push(game);
      try { await this.persist(this.games); }
      catch (error) { this.games = this.games.filter(item => item.id !== game.id); await removeCover(game.id); throw error; }
      return { status: 'accepted', game, candidates: [], reasons: selected.reasons };
    } catch (error) {
      await removeCover(pending.id);
      throw error;
    }
  }

  /** Launch ONLY a previously added, verified executable (never a renderer-supplied path). */
  async launch(id: string): Promise<GameRecord> {
    await this.init();
    if (process.platform !== 'win32') throw new Error('Game launching is supported on Windows only.');
    const game = this.games.find(item => item.id === id && item.status === 'verified');
    if (!game) throw new Error('The selected game is not in your verified library.');
    if (this.launchedProcesses.has(id) || this.pendingLaunches.has(id)) throw new Error('This game is already starting or running.');
    this.pendingLaunches.add(id);
    try {
      const info = await stat(game.exePath).catch(() => null);
      if (!info?.isFile()) throw new Error('Game executable was not found. Locate or re-add the game.');
      await new Promise<void>((resolve, reject) => {
        const child = spawn(game.exePath, [], {
          cwd: path.win32.dirname(game.exePath),
          detached: true,
          windowsHide: false,
          stdio: 'ignore',
          shell: false
        });
        child.once('error', reject);
        child.once('spawn', () => {
          const startedAt = Date.now();
          const pid = typeof child.pid === 'number' ? child.pid : 0;
          const session: {
            pid: number;
            startedAt: number;
            creditedSeconds: number;
            timer: ReturnType<typeof setInterval>;
            pendingSave: Promise<void>;
            ending: boolean;
          } = {
            pid, startedAt, creditedSeconds: 0, timer: undefined as unknown as ReturnType<typeof setInterval>,
            pendingSave: Promise.resolve(), ending: false
          };
          // Host-owned accounting: queue each write, then account for only new elapsed seconds.
          // The renderer only displays the counter and must never independently add game time.
          const recordElapsed = (final: boolean): void => {
            session.pendingSave = session.pendingSave.then(async () => {
              const elapsed = Math.max(0, Math.floor((Date.now() - session.startedAt) / 1000));
              const due = elapsed - session.creditedSeconds;
              if (due <= 0 || (!final && due < 30)) return;
              const saved = await this.markPlayed(id, due);
              if (saved) session.creditedSeconds += due;
            }).catch(() => { /* retry the unsaved interval on the next tick */ });
          };
          session.timer = setInterval(() => {
            if (!session.ending) recordElapsed(false);
          }, 15_000);
          const finish = () => {
            if (session.ending) return;
            session.ending = true;
            clearInterval(session.timer);
            recordElapsed(true);
            void session.pendingSave.finally(() => {
              if (this.launchedProcesses.get(id) === session) this.launchedProcesses.delete(id);
            });
          };
          this.launchedProcesses.set(id, session);
          child.once('exit', finish);
          child.once('close', finish);
          child.unref();
          resolve();
        });
      });
      return (await this.markPlayed(id, 0)) ?? game;
    } finally {
      this.pendingLaunches.delete(id);
    }
  }

  /** Persist remaining session seconds before the host exits, without closing game processes. */
  async flushActivePlaytime(): Promise<void> {
    await Promise.all([...this.launchedProcesses].map(async ([id, session]) => {
      session.pendingSave = session.pendingSave.then(async () => {
        const elapsed = Math.max(0, Math.floor((Date.now() - session.startedAt) / 1000));
        const due = elapsed - session.creditedSeconds;
        if (due <= 0) return;
        const saved = await this.markPlayed(id, due);
        if (saved) session.creditedSeconds += due;
      }).catch(() => undefined);
      await session.pendingSave;
    }));
  }

  /** Tracks the EXE FORGE launched. A separate launcher EXE may exit before its actual game. */
  gameProcessState(id: string): { state: 'running' | 'stopped'; pid?: number; elapsedSeconds?: number } {
    const running = this.launchedProcesses.get(id);
    return running
      ? { state: 'running', pid: running.pid, elapsedSeconds: Math.floor((Date.now() - running.startedAt) / 1000) }
      : { state: 'stopped' };
  }

  async remove(id: string): Promise<boolean> {
    await this.init();
    const before = this.games.length;
    const remaining = this.games.filter(g => g.id !== id);
    if (before === remaining.length) return false;
    await this.persist(remaining);
    this.games = remaining;
    await Promise.allSettled([removeCover(id), removeScreenshots(id)]);
    return true;
  }

  async pin(id: string): Promise<GameRecord | undefined> {
    await this.init();
    const index = this.games.findIndex(g => g.id === id);
    if (index < 0) return undefined;
    const previous = this.games[index];
    this.games[index] = togglePinned(this.games[index]);
    try { await this.persist(this.games); }
    catch (error) { this.games[index] = previous; throw error; }
    return this.games[index];
  }

  /** Serialized host-side playtime persistence. Prevents overlapping writes losing seconds. */
  async markPlayed(id: string, deltaSeconds = 0): Promise<GameRecord | undefined> {
    const write = async (): Promise<GameRecord | undefined> => {
      await this.init();
      const index = this.games.findIndex(g => g.id === id);
      if (index < 0) return undefined;
      const previous = this.games[index];
      this.games[index] = updatePlayState(previous, deltaSeconds);
      try { await saveLibrary(this.games); }
      catch (error) { this.games[index] = previous; throw error; }
      return { ...this.games[index] };
    };
    const attempt = this.playWriteQueue.then(write, write);
    this.playWriteQueue = attempt.then(() => undefined, () => undefined);
    return attempt;
  }

}
