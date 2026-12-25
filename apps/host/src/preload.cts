import { contextBridge, ipcRenderer } from 'electron';

const api = Object.freeze({
  settings: Object.freeze({
    getAll: () => ipcRenderer.invoke('settings:ui:get-all'),
    setAll: (values: unknown) => ipcRenderer.invoke('settings:ui:set-all', values)
  }),
  engine: Object.freeze({
    status: () => ipcRenderer.invoke('engine:status'),
    sync: () => ipcRenderer.invoke('engine:sync'),
    pin: (pin: string, deviceName: string) => ipcRenderer.invoke('engine:pin', pin, deviceName),
    routes: (phoneIp: string | null) => ipcRenderer.invoke('engine:routes', phoneIp)
  }),
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (value: unknown) => ipcRenderer.invoke('config:set', value),
  getSettingsCapabilities: () => ipcRenderer.invoke('settings:capabilities'),
  exportSettings: () => ipcRenderer.invoke('settings:export'),
  importSettings: () => ipcRenderer.invoke('settings:import'),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),
  getVersion: () => ipcRenderer.invoke('app:version'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  stageUpdate: (manifest: unknown) => ipcRenderer.invoke('update:stage', manifest),
  patch: Object.freeze({
    status: () => ipcRenderer.invoke('patch:status'),
    choose: () => ipcRenderer.invoke('patch:choose'),
    apply: (id: string, acceptUnsigned: boolean) => ipcRenderer.invoke('patch:apply', id, acceptUnsigned === true),
    rollback: () => ipcRenderer.invoke('patch:rollback'),
    lastResult: () => ipcRenderer.invoke('patch:last-result')
  }),
  getUpdateSettings: () => ipcRenderer.invoke('update:get-settings'),
  setUpdateSettings: (value: { manifestUrl?: string; publicKeyB64?: string }) =>
    ipcRenderer.invoke('update:set-settings', value),
  getSystemStats: () => ipcRenderer.invoke('system:stats'),
  exportDiagnostics: () => ipcRenderer.invoke('diagnostics:export'),
  listGames: () => ipcRenderer.invoke('library:list'),
  refreshGameRequirements: (id: string) => ipcRenderer.invoke('library:requirements', id),
  refreshGamePresentation: (id: string, force = false) => ipcRenderer.invoke('library:refresh-presentation', id, force),
  launchGame: (id: string) => ipcRenderer.invoke('library:launch', id),
  getGameProcessState: (id: string) => ipcRenderer.invoke('library:process-state', id),
  addGame: () => ipcRenderer.invoke('library:add-dialog'),
  beginAddGame: () => ipcRenderer.invoke('library:begin-add'),
  orbitSearch: (pendingId: string, query: string, requestId: number) =>
    ipcRenderer.invoke('orbit:search', pendingId, query, requestId),
  orbitChoose: (pendingId: string, requestId: number, index: number) =>
    ipcRenderer.invoke('orbit:choose', pendingId, requestId, index),
  orbitCommit: (pendingId: string, coverIndex: number | null) =>
    ipcRenderer.invoke('orbit:commit', pendingId, coverIndex),
  orbitCancel: (pendingId: string) => ipcRenderer.invoke('orbit:cancel', pendingId),
  onOrbitProgress: (callback: (progress: { pendingId: string; stage: string; detail: string | null }) => void) => {
    const handler = (_event: unknown, progress: { pendingId: string; stage: string; detail: string | null }) =>
      callback(progress);
    ipcRenderer.on('orbit:progress', handler);
    return () => {
      ipcRenderer.removeListener('orbit:progress', handler);
    };
  },
  selectMetadataCandidate: (pendingId: string, index: number) =>
    ipcRenderer.invoke('library:select-candidate', pendingId, index),
  removeGame: (id: string) => ipcRenderer.invoke('library:remove', id),
  togglePin: (id: string) => ipcRenderer.invoke('library:pin', id),
  markPlayed: (id: string, deltaSeconds?: number) => ipcRenderer.invoke('library:mark-played', id, deltaSeconds ?? 0),
  listDevices: () => ipcRenderer.invoke('devices:list'),
  revokeDevice: (deviceId: string) => ipcRenderer.invoke('devices:revoke', deviceId),
  openPairing: async () => {
    try {
      const result = await ipcRenderer.invoke('pairing:open');
      return result && typeof result === 'object' ? result : { ok: false, error: 'The pairing service returned an invalid response.' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: message.slice(0, 240) };
    }
  },
  pairingStatus: () => ipcRenderer.invoke('pairing:status'),
  startStreaming: () => ipcRenderer.invoke('stream:start'),
  stopStreaming: () => ipcRenderer.invoke('stream:stop'),
  listLayouts: () => ipcRenderer.invoke('layout:list'),
  saveLayout: (layout: unknown) => ipcRenderer.invoke('layout:save', layout),
  removeLayout: (id: string) => ipcRenderer.invoke('layout:remove', id),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximize: () => ipcRenderer.invoke('window:maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  getKeyMap: () => ipcRenderer.invoke('keymap:get'),
  setKeyMapMode: (mode: 'off' | 'keyboard' | 'controller') => ipcRenderer.invoke('keymap:set-mode', mode),
  setKeyMapActive: (id: string) => ipcRenderer.invoke('keymap:set-active', id),
  saveKeyMapProfile: (profile: unknown) => ipcRenderer.invoke('keymap:save-profile', profile),
  resetKeyMapProfile: (id: string) => ipcRenderer.invoke('keymap:reset-profile', id),
  restartApp: () => ipcRenderer.invoke('app:restart')
});

contextBridge.exposeInMainWorld('forge', api);
