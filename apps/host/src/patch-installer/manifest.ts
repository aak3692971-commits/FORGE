import { createHash, verify as verifySignature } from 'node:crypto';
import { compareVersions } from '../update/manifest.js';

/**
 * FORGE patch package (.zip)
 *
 *   forge-update.json          manifest (this file)
 *   payload/<target path>      one entry per file listed in manifest.files
 *
 * Every file is checked against its SHA-256 before anything on disk is touched. When a release public key is
 * configured the manifest signature (Ed25519) is mandatory.
 */
export type PatchLayout = 'installed' | 'source';

export interface PatchFileEntry { path: string; size: number; sha256: string; }

export interface PatchManifest {
  schema: 1;
  product: 'FORGE-Host';
  /** installed = Windows install folder (targets live under resources/). source = apps/host folder (targets live under dist/). */
  layout: PatchLayout;
  version: string;
  minVersion?: string;
  createdAt: string;
  notes: string;
  files: PatchFileEntry[];
  delete: string[];
  signature?: string;
}

export const MANIFEST_NAME = 'forge-update.json';
export const PAYLOAD_PREFIX = 'payload/';
export const MAX_MANIFEST_BYTES = 512 * 1024;
export const MAX_FILES = 20_000;
export const MAX_FILE_BYTES = 1024 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
export const TARGET_ROOTS: Record<PatchLayout, string> = { installed: 'resources/', source: 'dist/' };

const SHA_RE = /^[a-f0-9]{64}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Returns the cleaned target path or throws. Targets are always forward-slash, relative, inside the layout's root. */
export function normalizeTargetPath(layout: PatchLayout, value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 240) throw new Error('A patch path is missing or too long.');
  if (/[\u0000-\u001f\\:*?"<>|]/.test(value)) throw new Error(`Unsafe characters in patch path: ${JSON.stringify(value)}`);
  if (value.startsWith('/') || value.endsWith('/')) throw new Error(`Patch path must be relative to the app: ${value}`);
  const parts = value.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') throw new Error(`Patch path is not allowed: ${value}`);
    if (/[ .]$/.test(part)) throw new Error(`Patch path segment cannot end with a space or dot: ${value}`);
    if (RESERVED.test(part)) throw new Error(`Patch path uses a reserved Windows name: ${value}`);
    if (/\.forge-(new|old)$/i.test(part)) throw new Error(`Patch path uses a reserved suffix: ${value}`);
  }
  if (!value.toLowerCase().startsWith(TARGET_ROOTS[layout])) {
    throw new Error(`A ${layout} patch may only change files under ${TARGET_ROOTS[layout]} (found ${value}).`);
  }
  return value;
}

export function validateManifest(input: unknown): PatchManifest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('forge-update.json is not a valid manifest.');
  const m = input as Record<string, unknown>;
  if (m.schema !== 1) throw new Error('Unsupported patch format version.');
  if (m.product !== 'FORGE-Host') throw new Error('This patch is not for FORGE Host.');
  if (m.layout !== 'installed' && m.layout !== 'source') throw new Error('Patch layout must be "installed" or "source".');
  const layout = m.layout as PatchLayout;
  if (typeof m.version !== 'string' || !VERSION_RE.test(m.version)) throw new Error('Patch version is invalid.');
  if (m.minVersion !== undefined && (typeof m.minVersion !== 'string' || !VERSION_RE.test(m.minVersion))) throw new Error('Patch minVersion is invalid.');
  if (typeof m.createdAt !== 'string' || Number.isNaN(Date.parse(m.createdAt))) throw new Error('Patch createdAt is invalid.');
  const notes = typeof m.notes === 'string' ? m.notes.slice(0, 4000) : '';
  if (!Array.isArray(m.files) || !Array.isArray(m.delete ?? [])) throw new Error('Patch file lists are invalid.');
  if (m.files.length + (m.delete as unknown[] ?? []).length === 0) throw new Error('This patch does not change anything.');
  if (m.files.length + (m.delete as unknown[] ?? []).length > MAX_FILES) throw new Error('This patch lists too many files.');
  const seen = new Set<string>();
  const claim = (p: string) => {
    const key = p.toLowerCase();
    if (seen.has(key)) throw new Error(`Patch lists ${p} more than once.`);
    seen.add(key);
  };
  let total = 0;
  const files: PatchFileEntry[] = m.files.map((raw: unknown) => {
    if (!raw || typeof raw !== 'object') throw new Error('A patch file entry is invalid.');
    const f = raw as Record<string, unknown>;
    const p = normalizeTargetPath(layout, f.path);
    claim(p);
    if (typeof f.size !== 'number' || !Number.isSafeInteger(f.size) || f.size < 0 || f.size > MAX_FILE_BYTES) throw new Error(`Invalid size for ${p}.`);
    if (typeof f.sha256 !== 'string' || !SHA_RE.test(f.sha256.toLowerCase())) throw new Error(`Invalid SHA-256 for ${p}.`);
    total += f.size;
    if (total > MAX_TOTAL_BYTES) throw new Error('The patch is larger than the 2 GB limit.');
    return { path: p, size: f.size, sha256: f.sha256.toLowerCase() };
  });
  const del: string[] = ((m.delete ?? []) as unknown[]).map(raw => { const p = normalizeTargetPath(layout, raw); claim(p); return p; });
  let signature: string | undefined;
  if (m.signature !== undefined) {
    if (typeof m.signature !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(m.signature)) throw new Error('Patch signature is malformed.');
    signature = m.signature;
  }
  return { schema: 1, product: 'FORGE-Host', layout, version: m.version, ...(m.minVersion ? { minVersion: m.minVersion as string } : {}), createdAt: m.createdAt, notes, files, delete: del, ...(signature ? { signature } : {}) };
}

/** Deterministic byte string that the release key signs. Key order and list order are fixed. */
export function canonicalPatchPayload(m: Omit<PatchManifest, 'signature'>): string {
  const files = [...m.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(f => ({ path: f.path, size: f.size, sha256: f.sha256 }));
  const del = [...m.delete].sort();
  return JSON.stringify({ schema: m.schema, product: m.product, layout: m.layout, version: m.version, minVersion: m.minVersion ?? null, createdAt: m.createdAt, notes: m.notes, files, delete: del });
}

export function verifyPatchSignature(manifest: PatchManifest, publicKeyB64: string): boolean {
  if (!manifest.signature || !publicKeyB64) return false;
  try {
    const { signature, ...payload } = manifest;
    return verifySignature(null, Buffer.from(canonicalPatchPayload(payload)), { key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' }, Buffer.from(signature, 'base64'));
  } catch { return false; }
}

export function assertVersionRules(manifest: PatchManifest, currentVersion: string): void {
  if (compareVersions(manifest.version, currentVersion) <= 0) {
    throw new Error(`This patch is version ${manifest.version}, but FORGE is already on ${currentVersion}. Patches must be newer.`);
  }
  if (manifest.minVersion && compareVersions(currentVersion, manifest.minVersion) < 0) {
    throw new Error(`This patch needs FORGE ${manifest.minVersion} or newer first (you have ${currentVersion}).`);
  }
}

export function sha256Hex(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
