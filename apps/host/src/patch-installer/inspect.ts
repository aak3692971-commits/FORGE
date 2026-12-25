import { randomUUID, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  MANIFEST_NAME, MAX_FILE_BYTES, MAX_FILES, MAX_MANIFEST_BYTES, MAX_TOTAL_BYTES, PAYLOAD_PREFIX,
  assertVersionRules, canonicalPatchPayload, normalizeTargetPath, validateManifest, verifyPatchSignature,
  type PatchLayout, type PatchManifest
} from './manifest.js';
import { ZipArchive } from './zip.js';

export type SignatureState = 'verified' | 'unsigned' | 'unverifiable';

export interface InspectContext {
  layout: PatchLayout;
  currentVersion: string;
  /** SPKI DER base64 Ed25519 release key. When set, an unsigned or badly signed patch is rejected. */
  publicKeyB64: string;
  stagingRoot: string;
}

export interface StagedPatch {
  id: string;
  dir: string;
  payloadDir: string;
  zipPath: string;
  zipSha256: string;
  manifest: PatchManifest;
  signature: SignatureState;
  totalBytes: number;
}

/** What the UI shows before the user confirms. Contains no filesystem paths of the staging area. */
export interface PatchPreview {
  id: string;
  version: string;
  currentVersion: string;
  notes: string;
  createdAt: string;
  fileCount: number;
  deleteCount: number;
  totalBytes: number;
  signature: SignatureState;
  needsUnsignedConfirmation: boolean;
  files: string[];
}

export function toPreview(staged: StagedPatch, currentVersion: string): PatchPreview {
  return {
    id: staged.id, version: staged.manifest.version, currentVersion, notes: staged.manifest.notes, createdAt: staged.manifest.createdAt,
    fileCount: staged.manifest.files.length, deleteCount: staged.manifest.delete.length, totalBytes: staged.totalBytes,
    signature: staged.signature, needsUnsignedConfirmation: staged.signature !== 'verified',
    files: [...staged.manifest.files.map(f => f.path), ...staged.manifest.delete.map(p => `${p} (removed)`)].slice(0, 200)
  };
}

export async function assertZipFile(file: string): Promise<void> {
  if (!/\.zip$/i.test(file)) throw new Error('Please choose a .zip file.');
  const info = await stat(file);
  if (!info.isFile() || info.size < 22) throw new Error('That file is empty or not a zip.');
  const handle = await open(file, 'r');
  try {
    const head = Buffer.alloc(4);
    await handle.read(head, 0, 4, 0);
    if (head.readUInt32LE(0) !== 0x04034b50 && head.readUInt32LE(0) !== 0x06054b50) throw new Error('That file is not a valid zip.');
  } finally { await handle.close(); }
}

async function hashFile(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * Fully verifies a patch zip and extracts it into a private staging folder. Nothing outside `stagingRoot` is touched.
 * Throws a user-readable Error on any problem and cleans its staging folder up.
 */
export async function inspectPatchZip(zipPath: string, ctx: InspectContext): Promise<StagedPatch> {
  await assertZipFile(zipPath);
  const id = randomUUID();
  const dir = path.join(ctx.stagingRoot, id);
  const payloadDir = path.join(dir, 'payload');
  let archive: ZipArchive | null = null;
  try {
    archive = await ZipArchive.open(zipPath, { maxEntries: MAX_FILES + 2000, maxEntryBytes: MAX_FILE_BYTES, maxTotalBytes: MAX_TOTAL_BYTES });
    const manifestEntry = archive.find(MANIFEST_NAME);
    if (!manifestEntry) throw new Error('This is not a FORGE patch: forge-update.json is missing.');
    let raw: unknown;
    try { raw = JSON.parse((await archive.readSmall(manifestEntry, MAX_MANIFEST_BYTES)).toString('utf8')); } catch (e) {
      throw new Error(e instanceof SyntaxError ? 'forge-update.json is not valid JSON.' : (e as Error).message);
    }
    const manifest = validateManifest(raw);
    if (manifest.layout !== ctx.layout) {
      throw new Error(ctx.layout === 'installed'
        ? 'This patch is for a source-folder FORGE, but this is the installed app.'
        : 'This patch is for the installed FORGE app, but this copy runs from source.');
    }
    assertVersionRules(manifest, ctx.currentVersion);

    let signature: SignatureState;
    if (ctx.publicKeyB64) {
      if (!manifest.signature) throw new Error('This patch is not signed, and this FORGE requires signed patches.');
      if (!verifyPatchSignature(manifest, ctx.publicKeyB64)) throw new Error('The patch signature is invalid. It was not made by your release key, or it was modified.');
      signature = 'verified';
    } else signature = manifest.signature ? 'unverifiable' : 'unsigned';

    // The archive must contain exactly manifest + declared payload files (no hidden extras).
    const declared = new Map(manifest.files.map(f => [PAYLOAD_PREFIX + f.path, f]));
    for (const e of archive.entries) {
      if (e.isDirectory || e.name === MANIFEST_NAME) continue;
      if (!e.name.startsWith(PAYLOAD_PREFIX)) throw new Error(`The zip contains an unexpected file: ${e.name}`);
      normalizeTargetPath(manifest.layout, e.name.slice(PAYLOAD_PREFIX.length));
      if (!declared.has(e.name)) throw new Error(`The zip contains a file that the manifest does not list: ${e.name}`);
    }
    await mkdir(payloadDir, { recursive: true, mode: 0o700 });
    let totalBytes = 0;
    for (const file of manifest.files) {
      const entry = archive.find(PAYLOAD_PREFIX + file.path);
      if (!entry || entry.isDirectory) throw new Error(`The zip is missing ${file.path}.`);
      if (entry.size !== file.size) throw new Error(`${file.path} has the wrong size.`);
      const dest = path.join(payloadDir, ...file.path.split('/'));
      await mkdir(path.dirname(dest), { recursive: true });
      const got = await archive.extract(entry, dest);
      if (got.sha256 !== file.sha256) throw new Error(`${file.path} does not match its checksum. The patch is damaged or has been tampered with.`);
      totalBytes += got.size;
    }
    const zipSha256 = await hashFile(zipPath);
    void canonicalPatchPayload;
    return { id, dir, payloadDir, zipPath, zipSha256, manifest, signature, totalBytes };
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally { await archive?.close().catch(() => undefined); }
}
