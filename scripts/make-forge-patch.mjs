#!/usr/bin/env node
// Builds FORGE Host patch zips (forge-update.json + payload/...) and manages the optional release signing key.
//
//   node scripts/make-forge-patch.mjs keygen --out <folder>
//   node scripts/make-forge-patch.mjs build --layout installed --version 0.0.2 --from <folder> [--base <old folder>]
//        [--notes "text"] [--min-version 0.0.1] [--delete resources/old.bin,...] [--key <private.pem>] --out patch.zip
//
// <folder> is laid out exactly like the target: for "installed" it contains resources/..., for "source" it contains dist/...
// With --base, only files that differ from <old folder> are included and files that no longer exist are listed for deletion.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const TARGET_ROOTS = { installed: 'resources/', source: 'dist/' };

const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let v = i; for (let b = 0; b < 8; b++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1; t[i] = v >>> 0; } return t; })();
export function crc32(buf) { let v = 0xffffffff; for (let i = 0; i < buf.length; i++) v = CRC[(v ^ buf[i]) & 0xff] ^ (v >>> 8); return (v ^ 0xffffffff) >>> 0; }

/** entries: [{ name, data: Buffer }] */
export function buildZip(entries) {
  const locals = []; const central = []; let offset = 0;
  const dosTime = 0x6000; const dosDate = 0x5a21; // fixed timestamp keeps builds reproducible
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data; const method = useDeflate ? 8 : 0; const crc = crc32(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, body);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x031e, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(0o100644 << 16 >>> 0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export function canonicalPayload(m) {
  const files = [...m.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(f => ({ path: f.path, size: f.size, sha256: f.sha256 }));
  return JSON.stringify({ schema: m.schema, product: m.product, layout: m.layout, version: m.version, minVersion: m.minVersion ?? null, createdAt: m.createdAt, notes: m.notes, files, delete: [...m.delete].sort() });
}

async function walk(dir, base = dir, out = []) {
  for (const name of await readdir(dir)) {
    const full = path.join(dir, name); const info = await stat(full);
    if (info.isDirectory()) await walk(full, base, out);
    else if (info.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}
const sha = buf => createHash('sha256').update(buf).digest('hex');

export async function buildPatch({ layout, version, from, base, notes = '', minVersion, deletes = [], keyFile, out }) {
  if (!TARGET_ROOTS[layout]) throw new Error('--layout must be "installed" or "source"');
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version ?? '')) throw new Error('--version must look like 1.2.3 or 1.2.3-name');
  const root = TARGET_ROOTS[layout];
  const newFiles = (await walk(from)).filter(p => p.toLowerCase().startsWith(root));
  if (!newFiles.length) throw new Error(`No files under ${root} found in ${from}`);
  const files = []; const payload = []; const baseFiles = base ? new Set((await walk(base)).filter(p => p.toLowerCase().startsWith(root))) : new Set();
  for (const rel of newFiles.sort()) {
    const data = await readFile(path.join(from, ...rel.split('/')));
    if (base && baseFiles.has(rel)) { const old = await readFile(path.join(base, ...rel.split('/'))); if (sha(old) === sha(data)) continue; }
    files.push({ path: rel, size: data.length, sha256: sha(data) }); payload.push({ name: `payload/${rel}`, data });
  }
  const del = new Set(deletes);
  if (base) { const now = new Set(newFiles); for (const rel of baseFiles) if (!now.has(rel)) del.add(rel); }
  if (!files.length && !del.size) throw new Error('Nothing differs between the two folders; no patch was created.');
  const manifest = { schema: 1, product: 'FORGE-Host', layout, version, ...(minVersion ? { minVersion } : {}), createdAt: new Date().toISOString(), notes, files, delete: [...del].sort() };
  if (keyFile) {
    const key = createPrivateKey(await readFile(keyFile));
    manifest.signature = sign(null, Buffer.from(canonicalPayload(manifest)), key).toString('base64');
  }
  const zip = buildZip([{ name: 'forge-update.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) }, ...payload]);
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, zip);
  return { manifest, bytes: zip.length };
}

export async function keygen(outDir) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  await mkdir(outDir, { recursive: true });
  const priv = path.join(outDir, 'forge-patch-private.pem');
  await writeFile(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  await writeFile(path.join(outDir, 'forge-patch-public-key.txt'), pub + '\n');
  return { priv, pub };
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv; const o = {};
  for (let i = 0; i < rest.length; i++) { const a = rest[i]; if (a.startsWith('--')) { o[a.slice(2)] = rest[i + 1]?.startsWith('--') || rest[i + 1] === undefined ? 'true' : rest[++i]; } }
  return { cmd, o };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { cmd, o } = parseArgs(process.argv.slice(2));
  try {
    if (cmd === 'keygen') {
      const r = await keygen(o.out ?? '.');
      console.log(`Private key (keep secret, never commit): ${r.priv}\nPublic key (paste into FORGE > Updates, or update-public-key.txt):\n${r.pub}`);
    } else if (cmd === 'build') {
      const r = await buildPatch({ layout: o.layout, version: o.version, from: o.from, base: o.base, notes: o.notes ?? '', minVersion: o['min-version'], deletes: o.delete ? o.delete.split(',').map(s => s.trim()).filter(Boolean) : [], keyFile: o.key, out: o.out ?? 'forge-patch.zip' });
      console.log(`Wrote ${o.out ?? 'forge-patch.zip'} (${r.bytes} bytes): ${r.manifest.files.length} file(s), ${r.manifest.delete.length} removal(s), ${r.manifest.signature ? 'signed' : 'UNSIGNED'}.`);
    } else {
      console.log('Usage:\n  keygen --out <folder>\n  build --layout installed|source --version X.Y.Z --from <folder> [--base <old folder>] [--notes text] [--min-version X.Y.Z] [--delete a,b] [--key private.pem] --out patch.zip');
      process.exitCode = cmd ? 1 : 0;
    }
  } catch (e) { console.error(`Error: ${e.message}`); process.exitCode = 1; }
}
