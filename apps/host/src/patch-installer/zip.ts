import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

export interface ZipEntry {
  name: string;
  method: 0 | 8;
  crc32: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  isDirectory: boolean;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let v = i; for (let b = 0; b < 8; b++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1; t[i] = v >>> 0; }
  return t;
})();
export function crc32Update(crc: number, bytes: Uint8Array): number {
  let v = crc ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) v = CRC_TABLE[(v ^ bytes[i]!) & 0xff]! ^ (v >>> 8);
  return (v ^ 0xffffffff) >>> 0;
}

export interface ZipLimits { maxEntries: number; maxEntryBytes: number; maxTotalBytes: number; }

/** Minimal, defensive ZIP reader: stored/deflate only; rejects ZIP64, encryption, links, duplicates and bad names. */
export class ZipArchive {
  private constructor(private readonly handle: FileHandle, private readonly file: string, readonly entries: ZipEntry[]) {}

  static async open(file: string, limits: ZipLimits): Promise<ZipArchive> {
    const handle = await open(file, 'r');
    try {
      const { size } = await handle.stat();
      if (size < 22) throw new Error('That file is not a valid zip.');
      const tailLen = Math.min(size, 0xffff + 22);
      const tail = Buffer.alloc(tailLen);
      await handle.read(tail, 0, tailLen, size - tailLen);
      let eocd = -1;
      for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
      if (eocd < 0) throw new Error('That file is not a valid zip (no directory found).');
      if (eocd >= 20 && tail.readUInt32LE(eocd - 20) === 0x07064b50) throw new Error('ZIP64 archives are not supported.');
      const disk = tail.readUInt16LE(eocd + 4); const cdDisk = tail.readUInt16LE(eocd + 6);
      const count = tail.readUInt16LE(eocd + 10); const cdSize = tail.readUInt32LE(eocd + 12); const cdOffset = tail.readUInt32LE(eocd + 16);
      if (disk !== 0 || cdDisk !== 0) throw new Error('Multi-part zips are not supported.');
      if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error('ZIP64 archives are not supported.');
      if (count > limits.maxEntries) throw new Error('The zip contains too many entries.');
      if (cdOffset + cdSize > size || cdSize > 64 * 1024 * 1024) throw new Error('The zip directory is corrupt.');
      const cd = Buffer.alloc(cdSize);
      await handle.read(cd, 0, cdSize, cdOffset);
      const entries: ZipEntry[] = [];
      const seen = new Set<string>();
      let total = 0; let p = 0;
      for (let n = 0; n < count; n++) {
        if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new Error('The zip directory is corrupt.');
        const madeBy = cd.readUInt16LE(p + 4);
        const flags = cd.readUInt16LE(p + 8); const method = cd.readUInt16LE(p + 10);
        const crc = cd.readUInt32LE(p + 16); const csize = cd.readUInt32LE(p + 20); const usize = cd.readUInt32LE(p + 24);
        const nameLen = cd.readUInt16LE(p + 28); const extraLen = cd.readUInt16LE(p + 30); const commentLen = cd.readUInt16LE(p + 32);
        const extAttr = cd.readUInt32LE(p + 38); const localOffset = cd.readUInt32LE(p + 42);
        const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
        p += 46 + nameLen + extraLen + commentLen;
        if (p > cd.length) throw new Error('The zip directory is corrupt.');
        if (flags & 0x1 || flags & 0x40) throw new Error('Encrypted zips are not supported.');
        if (csize === 0xffffffff || usize === 0xffffffff || localOffset === 0xffffffff) throw new Error('ZIP64 archives are not supported.');
        const isDirectory = name.endsWith('/');
        if (!isDirectory && method !== 0 && method !== 8) throw new Error(`Unsupported compression in ${name}.`);
        if ((madeBy >> 8) === 3 && ((extAttr >>> 16) & 0xf000) === 0xa000) throw new Error(`Links are not allowed in a patch (${name}).`);
        if (name.includes('\\') || name.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(name) || /[\u0000-\u001f]/.test(name) || /^[a-zA-Z]:/.test(name)) throw new Error(`Unsafe path in zip: ${JSON.stringify(name)}`);
        const key = name.toLowerCase();
        if (seen.has(key)) throw new Error(`The zip contains ${name} more than once.`);
        seen.add(key);
        if (usize > limits.maxEntryBytes) throw new Error(`${name} is too large.`);
        total += usize;
        if (total > limits.maxTotalBytes) throw new Error('The zip expands to more than the allowed size.');
        if (localOffset + 30 + csize > size) throw new Error('The zip is truncated or corrupt.');
        entries.push({ name, method: (method === 8 ? 8 : 0), crc32: crc, compressedSize: csize, size: usize, localOffset, isDirectory });
      }
      return new ZipArchive(handle, file, entries);
    } catch (e) { await handle.close(); throw e; }
  }

  find(name: string): ZipEntry | undefined { return this.entries.find(e => e.name === name); }

  private async dataStart(entry: ZipEntry): Promise<number> {
    const head = Buffer.alloc(30);
    await this.handle.read(head, 0, 30, entry.localOffset);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error(`The zip entry ${entry.name} is corrupt.`);
    return entry.localOffset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  }

  /** Streams one entry to `destination` (or nowhere), enforcing size and CRC. Returns the SHA-256 of what was written. */
  async extract(entry: ZipEntry, destination: string | null): Promise<{ sha256: string; size: number }> {
    if (entry.isDirectory) throw new Error('Cannot extract a directory.');
    const start = await this.dataStart(entry);
    const hash = createHash('sha256');
    let crc = 0; let bytes = 0;
    const meter = new Transform({
      transform: (chunk: Buffer, _enc, cb) => {
        bytes += chunk.length;
        if (bytes > entry.size) return cb(new Error(`${entry.name} is larger than it claims (possible zip bomb).`));
        crc = crc32Update(crc, chunk); hash.update(chunk); cb(null, chunk);
      }
    });
    const source = entry.compressedSize === 0 ? null : createReadStream(this.file, { start, end: start + entry.compressedSize - 1 });
    const sink = destination ? createWriteStream(destination, { flags: 'wx', mode: 0o600 }) : new Transform({ transform: (_c, _e, cb) => cb() });
    const { Readable } = await import('node:stream');
    const input = source ?? Readable.from([]);
    if (entry.method === 8) await pipeline(input, createInflateRaw(), meter, sink); else await pipeline(input, meter, sink);
    if (bytes !== entry.size) throw new Error(`${entry.name} is smaller than expected; the zip is damaged.`);
    if (crc !== entry.crc32) throw new Error(`${entry.name} failed its CRC check; the zip is damaged.`);
    return { sha256: hash.digest('hex'), size: bytes };
  }

  async readSmall(entry: ZipEntry, maxBytes: number): Promise<Buffer> {
    if (entry.size > maxBytes) throw new Error(`${entry.name} is too large.`);
    const { mkdtemp, readFile, rm } = await import('node:fs/promises');
    const os = await import('node:os'); const path = await import('node:path');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'forge-zip-'));
    const out = path.join(dir, 'e');
    try { await this.extract(entry, out); return await readFile(out); } finally { await rm(dir, { recursive: true, force: true }); }
  }

  async close(): Promise<void> { await this.handle.close(); }
}
