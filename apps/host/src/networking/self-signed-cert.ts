import { X509Certificate, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import path from 'node:path';

/**
 * Self-signed TLS certificate for the LAN signaling server, built with node:crypto only
 * (no openssl, no extra dependency).
 *
 * Trust model: the phone does not rely on a certificate authority. The pairing QR/PIN screen
 * shows this certificate's SHA-256 fingerprint and the phone pins it. Because the phone pins the
 * fingerprint, the host name / IP in the certificate does not have to match, so one long-lived
 * certificate keeps working when the PC's LAN address changes.
 */
export interface TlsMaterial { key: string; cert: string; fingerprint256: string }

const OID = {
  ecdsaSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1'
} as const;

function derLength(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}
const seq = (...p: Buffer[]) => der(0x30, ...p);
const set = (...p: Buffer[]) => der(0x31, ...p);
const octet = (b: Buffer) => der(0x04, b);
const bitString = (b: Buffer, unusedBits = 0) => der(0x03, Buffer.from([unusedBits]), b);
const utf8 = (s: string) => der(0x0c, Buffer.from(s, 'utf8'));
const bool = (v: boolean) => der(0x01, Buffer.from([v ? 0xff : 0x00]));
function integer(b: Buffer): Buffer {
  let v = b;
  while (v.length > 1 && v[0] === 0 && (v[1]! & 0x80) === 0) v = v.subarray(1);
  if (v[0]! & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
  return der(0x02, v);
}
function oid(dotted: string): Buffer {
  const parts = dotted.split('.').map(Number);
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (const part of parts.slice(2)) {
    const chunk = [part & 0x7f];
    for (let v = Math.floor(part / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return der(0x06, Buffer.from(out));
}
function utcTime(date: Date): Buffer {
  const p = (n: number) => String(n).padStart(2, '0');
  const text = `${p(date.getUTCFullYear() % 100)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
  return der(0x17, Buffer.from(text, 'ascii'));
}
function name(commonName: string, organization: string): Buffer {
  return seq(
    set(seq(oid(OID.organization), utf8(organization))),
    set(seq(oid(OID.commonName), utf8(commonName)))
  );
}
function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return seq(oid(id), ...(critical ? [bool(true)] : []), octet(value));
}
function sanValue(hosts: readonly string[]): Buffer {
  const names: Buffer[] = [];
  for (const host of hosts) {
    if (isIPv4(host)) names.push(der(0x87, Buffer.from(host.split('.').map(Number))));
    else if (/^[A-Za-z0-9.-]{1,253}$/.test(host)) names.push(der(0x82, Buffer.from(host, 'ascii')));
  }
  return seq(...names);
}

export function pemFromDer(label: string, derBytes: Buffer): string {
  const lines = derBytes.toString('base64').match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/** Generate a fresh ECDSA P-256 key and a self-signed server certificate. */
export function generateSelfSignedCert(options: { commonName?: string; hosts?: readonly string[]; days?: number; now?: Date } = {}): TlsMaterial {
  const now = options.now ?? new Date();
  const days = Math.max(1, Math.min(3650, Math.floor(options.days ?? 825)));
  const commonName = (options.commonName ?? 'FORGE Host').replace(/[^\x20-\x7e]/g, '').slice(0, 64) || 'FORGE Host';
  const hosts = ['localhost', '127.0.0.1', ...(options.hosts ?? [])].filter((v, i, a) => a.indexOf(v) === i).slice(0, 16);
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const notBefore = new Date(now.getTime() - 60 * 60 * 1000);
  const notAfter = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const serial = randomBytes(16); serial[0] = serial[0]! & 0x7f;
  const algorithm = seq(oid(OID.ecdsaSha256));
  const subject = name(commonName, 'FORGE');
  const tbs = seq(
    der(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    algorithm,
    subject,
    seq(utcTime(notBefore), utcTime(notAfter)),
    subject,
    Buffer.from(spki),
    der(0xa3, seq(
      extension(OID.basicConstraints, true, seq(bool(true))),
      extension(OID.keyUsage, true, bitString(Buffer.from([0xa4]), 2)),
      extension(OID.extKeyUsage, false, seq(oid(OID.serverAuth))),
      extension(OID.subjectAltName, false, sanValue(hosts))
    ))
  );
  const signature = sign('sha256', tbs, privateKey);
  const certDer = seq(tbs, algorithm, bitString(signature));
  const cert = pemFromDer('CERTIFICATE', certDer);
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { key, cert, fingerprint256: new X509Certificate(cert).fingerprint256 };
}

async function writeSecret(file: string, text: string) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, file);
  try { await chmod(file, 0o600); } catch { /* Windows ignores POSIX modes */ }
}

/** Load the persisted certificate, or create it on first run. A damaged pair is never silently replaced. */
export async function loadOrCreateTlsMaterial(dir: string, hosts: readonly string[] = [], now = new Date()): Promise<TlsMaterial> {
  await mkdir(dir, { recursive: true });
  const keyFile = path.join(dir, 'signaling-key.pem');
  const certFile = path.join(dir, 'signaling-cert.pem');
  let key: string | null = null; let cert: string | null = null;
  try { key = await readFile(keyFile, 'utf8'); cert = await readFile(certFile, 'utf8'); } catch { key = null; cert = null; }
  if (key === null || cert === null) {
    const created = generateSelfSignedCert({ hosts, now });
    await writeSecret(keyFile, created.key);
    await writeSecret(certFile, created.cert);
    return created;
  }
  let parsed: X509Certificate;
  let needsRegen = false;
  try {
    parsed = new X509Certificate(cert);
    const expiresAt = Date.parse(parsed.validTo);
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(expiresAt) || expiresAt - now.getTime() < sevenDaysMs || !parsed.ca) {
      needsRegen = true;
    }
  } catch {
    needsRegen = true;
  }
  if (!key.includes('PRIVATE KEY')) needsRegen = true;
  if (needsRegen) {
    const created = generateSelfSignedCert({ hosts, now });
    await writeSecret(keyFile, created.key);
    await writeSecret(certFile, created.cert);
    return created;
  }
  return { key, cert, fingerprint256: parsed!.fingerprint256 };
}
