declare global {
  interface Window {
    forge: {
      settings: { getAll: () => Promise<Record<string, string | number | boolean>>; setAll: (values: unknown) => Promise<{ ok: boolean; settings: Record<string, string | number | boolean> }> };
      launchGame: (id: string) => Promise<{ id: string; name: string; status: string; playTimeSeconds: number; lastPlayedAt?: string }>;
      markPlayed: (id: string, seconds?: number) => Promise<{ id: string; name: string; status: string; playTimeSeconds: number; lastPlayedAt?: string } | null>;
      getGameProcessState: (id: string) => Promise<{ state: "running" | "stopped"; pid?: number }>;
      refreshGamePresentation: (id: string) => Promise<{ status: 'ready' | 'unavailable'; game?: unknown }>;
      restartApp: () => Promise<boolean>;
      getConfig: () => Promise<import('./config.js').HostConfig>;
      setConfig: (value: unknown) => Promise<import('./config.js').HostConfig>;
      getSettingsCapabilities: () => Promise<{ platform: string; packaged: boolean; startupSupported: boolean; startupWarning: string | null; storagePath: string }>;
      exportSettings: () => Promise<{ cancelled: boolean; fileName?: string }>;
      importSettings: () => Promise<{ cancelled: boolean; config?: import('./config.js').HostConfig }>;
      resetSettings: () => Promise<import('./config.js').HostConfig>;
      getVersion: () => Promise<string>;
      updateFromFile: (mode: 'patch' | 'restore') => Promise<{ status: 'started' | 'cancelled' | 'rejected' | 'unavailable'; reason?: string }>;
      getSystemStats: () => Promise<import('./system-stats.js').SystemStats>;
      exportDiagnostics: () => Promise<{ status: 'saved' | 'cancelled' }>;
    };
  }
}
export {};
