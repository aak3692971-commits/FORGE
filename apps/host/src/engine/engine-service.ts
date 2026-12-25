import { EngineClient, type EngineStatus, type GameToSync, type SyncResult } from './engine-client.js';
import { SunshineManager, type SunshineState } from './sunshine-manager.js';

export interface EngineSummary { state: SunshineState; login: EngineStatus | 'unknown'; apps: number }

/** Glue between FORGE and the engine it runs: start it, keep its game list in step with the library, pass on pairing PINs. */
export class EngineService {
  private client: EngineClient | null = null;
  constructor(private readonly manager: SunshineManager, private readonly loadLogin: () => Promise<{ username: string; password: string } | null>) {}

  private async api(): Promise<EngineClient | null> {
    if (this.client) return this.client;
    const login = await this.loadLogin();
    if (!login) return null;     // an engine FORGE did not start has no login FORGE knows
    this.client = new EngineClient(login);
    return this.client;
  }

  start(): Promise<SunshineState> { return this.manager.start(); }
  stop(): Promise<void> { return this.manager.stop(); }

  async summary(): Promise<EngineSummary> {
    const api = await this.api();
    if (!api) return { state: this.manager.state, login: 'unknown', apps: 0 };
    const login = await api.status();
    const apps = login === 'ready' ? (await api.listApps().catch(() => [])).length : 0;
    return { state: this.manager.state, login, apps };
  }

  async submitPin(pin: string, deviceName: string): Promise<boolean> {
    const api = await this.api();
    if (!api) throw new Error('The streaming engine is not running under FORGE');
    return api.submitPin(pin, deviceName);
  }

  async syncGames(games: GameToSync[]): Promise<SyncResult> {
    const api = await this.api();
    if (!api) throw new Error('The streaming engine is not running under FORGE');
    return api.syncGames(games);
  }
}
