/**
 * Picks how the phone reaches the PC's streaming engine.
 *  - home:  same Wi-Fi/router, straight to the PC's local address (fastest, no internet used)
 *  - away:  over the internet to the router's public address (Sunshine opens the ports by UPnP),
 *           or to a private-network address (VPN) when one is set
 * The phone tries the list in order and keeps the first address that answers.
 */
export interface PcAddress { address: string; netmask: string }
export interface RouteInputs {
  /** The PC's own IPv4 addresses with their masks. */
  lan: PcAddress[];
  /** Router's public address, when known (FORGE already finds it for pairing). */
  publicAddress?: string | null;
  /** Address on a private VPN (Tailscale, WireGuard, ZeroTier), when the person set one. */
  vpnAddress?: string | null;
}
export interface Route { kind: 'home' | 'vpn' | 'away'; address: string }

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const toInt = (ip: string): number | null => {
  if (!IPV4.test(ip)) return null;
  const p = ip.split('.').map(Number);
  return p.some(n => n > 255) ? null : (((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0);
};

export function sameNetwork(phoneIp: string, pc: PcAddress): boolean {
  const a = toInt(phoneIp), b = toInt(pc.address), m = toInt(pc.netmask);
  return a !== null && b !== null && m !== null && ((a & m) >>> 0) === ((b & m) >>> 0);
}

/** Best-first list of addresses for a phone whose own IPv4 is `phoneIp` (null when unknown, e.g. on mobile data). */
export function planRoutes(inputs: RouteInputs, phoneIp: string | null): Route[] {
  const routes: Route[] = [];
  const home = inputs.lan.filter(a => !a.address.startsWith('169.254.') && !a.address.startsWith('127.'));
  const local = phoneIp ? home.filter(a => sameNetwork(phoneIp, a)) : [];
  for (const a of local) routes.push({ kind: 'home', address: a.address });
  if (inputs.vpnAddress && toInt(inputs.vpnAddress) !== null) routes.push({ kind: 'vpn', address: inputs.vpnAddress });
  if (inputs.publicAddress && toInt(inputs.publicAddress) !== null) routes.push({ kind: 'away', address: inputs.publicAddress });
  // Phone's network unknown: still try the PC's local addresses last, they cost nothing when they do not answer.
  if (!local.length) for (const a of home) routes.push({ kind: 'home', address: a.address });
  return routes;
}
