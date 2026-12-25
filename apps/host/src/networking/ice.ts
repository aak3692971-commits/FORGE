export interface IceServer { urls: string | string[]; username?: string; credential?: string }
export interface IceConfig { iceServers: IceServer[]; iceTransportPolicy: 'all' | 'relay' }

const TURN_RE = /^turns?:/i;
const ICE_URL_RE = /^(stuns?|turns?):(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)(?::([0-9]{1,5}))?(?:\?transport=(udp|tcp))?$/i;
const MAX_SERVERS = 8;
const MAX_URLS_PER_SERVER = 8;

function isValidUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 255 || /[\u0000-\u0020\u007f]/.test(value)) return false;
  const match = ICE_URL_RE.exec(value);
  if (!match) return false;
  const protocol = match[1]!.toLowerCase();
  const hostname = match[2]!;
  const port = match[3];
  const transport = match[4];
  // RFC 7065's transport query is for TURN only. STUN URLs have no path, fragment or credentials.
  if (transport && (!protocol.startsWith('turn') || (protocol === 'turns' && transport.toLowerCase() !== 'tcp'))) return false;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return false;
  if (!hostname.startsWith('[')) {
    const labels = hostname.split('.');
    if (hostname.length > 253 || labels.some(label => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'))) return false;
  }
  try {
    const parsed = new URL(`https://${hostname}${port ? `:${port}` : ''}`);
    if (!parsed.hostname || (port && Number(parsed.port) !== Number(port))) return false;
  } catch { return false; }
  return true;
}

/** Normalize untrusted ICE input. Invalid servers are discarded, never passed to libdatachannel. */
export function normalizeIceConfig(input: unknown): IceConfig {
  const x = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  if (x.iceTransportPolicy !== undefined && !['all', 'relay'].includes(String(x.iceTransportPolicy))) {
    throw new Error('ICE transport policy must be "all" or "relay".');
  }
  const raw = Array.isArray(x.iceServers) ? x.iceServers : [];
  const iceServers: IceServer[] = [];
  for (const item of raw.slice(0, MAX_SERVERS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const candidates = Array.isArray(o.urls)
      ? o.urls.slice(0, MAX_URLS_PER_SERVER)
      : [o.urls];
    const username = typeof o.username === 'string' && o.username.length > 0 && o.username.length <= 256 ? o.username : undefined;
    const credential = typeof o.credential === 'string' && o.credential.length > 0 && o.credential.length <= 1024 ? o.credential : undefined;
    const urls = candidates.filter(isValidUrl).filter(url => !TURN_RE.test(url) || Boolean(username && credential));
    if (!urls.length) continue;
    const out: IceServer = { urls: urls.length === 1 ? urls[0]! : urls };
    if (urls.some(url => TURN_RE.test(url))) {
      out.username = username;
      out.credential = credential;
    }
    iceServers.push(out);
  }
  const iceTransportPolicy = x.iceTransportPolicy === 'relay' ? 'relay' : 'all';
  if (iceTransportPolicy === 'relay' && !iceServers.some(server => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some(url => /^turns?:/i.test(url));
  })) {
    throw new Error('Relay-only ICE policy requires at least one valid TURN server with credentials.');
  }
  return { iceServers, iceTransportPolicy };
}

/** Read deployment-provided ICE servers without exposing TURN credentials to the renderer. */
export function readIceConfig(env: Record<string, string | undefined> = process.env): IceConfig {
  const raw = env.FORGE_ICE_SERVERS_JSON?.trim();
  let parsed: unknown = {};
  if (raw) {
    try { parsed = JSON.parse(raw); }
    catch { throw new Error('FORGE_ICE_SERVERS_JSON must contain valid JSON.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('FORGE_ICE_SERVERS_JSON must be a JSON object.');
    }
  }
  if (env.FORGE_ICE_TRANSPORT_POLICY && !['all', 'relay'].includes(env.FORGE_ICE_TRANSPORT_POLICY)) {
    throw new Error('FORGE_ICE_TRANSPORT_POLICY must be "all" or "relay".');
  }
  const base = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
  const policy = env.FORGE_ICE_TRANSPORT_POLICY === 'relay' || env.FORGE_ICE_TRANSPORT_POLICY === 'all'
    ? env.FORGE_ICE_TRANSPORT_POLICY
    : base.iceTransportPolicy;
  const normalized = normalizeIceConfig({ ...base, iceTransportPolicy: policy });
  if (raw && Array.isArray(base.iceServers) && base.iceServers.length > 0 && normalized.iceServers.length === 0) {
    throw new Error('FORGE_ICE_SERVERS_JSON contains no usable STUN/TURN servers. Check URLs and TURN credentials.');
  }
  return normalized;
}
