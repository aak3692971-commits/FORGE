import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

export interface ExecutableInfo {
  fileName?: string;
  originalFilename?: string;
  productName?: string;
  fileDescription?: string;
  companyName?: string;
  productVersion?: string;
  fileVersion?: string;
  internalName?: string;
  language?: string;
  fileSize?: number;
  signatureStatus?: string;
  signerSubject?: string;
  signerIssuer?: string;
  sha256?: string;
  detectedGameName?: string;
  detectedDeveloper?: string;
  inspectedAt?: string;
}

function normalizeName(raw: string): string {
  return String(raw || '').replace(/\.exe$/i, '').replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const GENERIC_EXECUTABLE_NAMES = /^(?:application|game|game client|game application|game launcher|launcher|bootstrapper|crashhandler|crash handler|unity crash handler(?: \d+)?|unreal crash reporter|unrealgame|uninstaller|installer|unity(?: player)?|unityplayer|unreal(?: engine)?|ue(?:4|5)?|godot(?: engine)?|windows application|program|setup|patcher|updater|redist|vcredist|client|server)(?: \d+(?:\.\d+)*)?$/i;

function cleanMetadataName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = normalizeName(value.replace(/\s*\([^)]*(?:32|64)[ -]?bit[^)]*\)\s*$/i, '').trim())
    .replace(/\b(?:win32|win64|shipping|development|debug|test|client|server|x64|x86)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!clean || clean.length < 2 || clean.length > 100 || GENERIC_EXECUTABLE_NAMES.test(clean)) return null;
  if (/^(?:[a-f0-9]{8,}|\d+(?:\.\d+){1,})$/i.test(clean)) return null;
  return clean;
}

export function suggestExecutableGameName(info: Partial<ExecutableInfo> | undefined, exePath: string): string {
  const pathApi = exePath.includes('\\') ? path.win32 : path;
  const candidates = [info?.detectedGameName, info?.productName, info?.fileDescription, info?.originalFilename, info?.internalName];
  for (const candidate of candidates) {
    const name = cleanMetadataName(candidate);
    if (name) return name;
  }
  // UE/Unity executables often live several levels below the install folder. Skip common
  // binary folders and use the nearest plausible game directory before falling back to the EXE.
  let folder = pathApi.dirname(exePath);
  for (let depth = 0; depth < 4; depth += 1) {
    const folderName = cleanMetadataName(pathApi.basename(folder));
    if (folderName && !/^(?:bin|binaries|win32|win64|shipping|development|engine|game|redist|system)$/i.test(folderName)) return folderName;
    const parent = pathApi.dirname(folder);
    if (!parent || parent === folder) break;
    folder = parent;
  }
  return cleanMetadataName(pathApi.basename(exePath)) || 'Unknown Game';
}

async function hashFile(file: string): Promise<string> {
  await stat(file);
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function probeWindowsExecutable(exePath: string): Promise<Partial<ExecutableInfo> | null> {
  if (process.platform !== 'win32') return null;
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$target = $env:FORGE_EXE_PATH
if ([string]::IsNullOrWhiteSpace($target)) { throw 'Missing executable path.' }
$item = Get-Item -LiteralPath $target
$vi = $item.VersionInfo
$hash = $null
try { $hash = Get-FileHash -LiteralPath $target -Algorithm SHA256 } catch {}
$sig = $null
try { $sig = Get-AuthenticodeSignature -LiteralPath $target } catch {}
$out = [ordered]@{
  fileName = $item.Name
  originalFilename = $vi.OriginalFilename
  productName = $vi.ProductName
  fileDescription = $vi.FileDescription
  companyName = $vi.CompanyName
  productVersion = $vi.ProductVersion
  fileVersion = $vi.FileVersion
  internalName = $vi.InternalName
  language = $vi.Language
  fileSize = [Int64]$item.Length
  signatureStatus = if ($sig) { [string]$sig.Status } else { $null }
  signerSubject = if ($sig -and $sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { $null }
  signerIssuer = if ($sig -and $sig.SignerCertificate) { $sig.SignerCertificate.Issuer } else { $null }
  sha256 = if ($hash) { [string]$hash.Hash } else { $null }
}
$out | ConvertTo-Json -Compress -Depth 4
`;
  return await new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true,
      env: { ...process.env, FORGE_EXE_PATH: exePath }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.on('error', () => resolve(null));
    child.on('close', async (code) => {
      if (code !== 0 || !stdout.trim()) return resolve(null);
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        resolve(null);
      }
    });
  });
}

export async function inspectExecutable(exePath: string): Promise<ExecutableInfo> {
  const base = path.basename(exePath);
  let fileSize = 0;
  try { fileSize = (await stat(exePath)).size; } catch {}
  const fallback: ExecutableInfo = {
    fileName: base,
    fileSize,
    inspectedAt: new Date().toISOString()
  };
  try {
    const probed = await probeWindowsExecutable(exePath);
    const merged: ExecutableInfo = { ...fallback, ...(probed ?? {}) };
    if (!merged.sha256) {
      try { merged.sha256 = await hashFile(exePath); } catch {}
    }
    // Version-resource metadata often contains the real game title even when the binary is
    // named Game-Win64-Shipping.exe, launcher.exe, or another generic runtime name.
    merged.detectedGameName = suggestExecutableGameName(merged, exePath);
    merged.detectedDeveloper ||= merged.companyName || '';
    merged.inspectedAt ||= new Date().toISOString();
    return merged;
  } catch {
    try { fallback.sha256 = await hashFile(exePath); } catch {}
    fallback.detectedGameName = suggestExecutableGameName(fallback, exePath);
    return fallback;
  }
}
