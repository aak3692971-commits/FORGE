/* Shared, defensive HTTP helpers for metadata providers. Errors never include request URLs because
   some providers carry API keys in the query string. */

export type FetchLike = typeof fetch;

export const MAX_COVER_BYTES = 5 * 1024 * 1024;
export const MAX_JSON_BYTES = 2 * 1024 * 1024;

export function text(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }

export function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  (timer as { unref?: () => void }).unref?.();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return controller.signal;
}

export async function fetchJson<T>(fetcher: FetchLike, label: string, url: string, signal: AbortSignal, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<T> {
  const response = await fetcher(url, { signal, method: init.method ?? 'GET', body: init.body, headers: { accept: 'application/json', ...init.headers } });
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}`);
  const length = Number(response.headers.get('content-length') || '0');
  if (length > MAX_JSON_BYTES) throw new Error(`${label} response too large`);
  const raw = await response.text();
  if (raw.length > MAX_JSON_BYTES) throw new Error(`${label} response too large`);
  return JSON.parse(raw) as T;
}

export function hostAllowed(hostname: string, allowed: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return allowed.some(entry => host === entry || host.endsWith(`.${entry}`));
}

export async function downloadCover(fetcher: FetchLike, label: string, url: string, allowedHosts: readonly string[], signal: AbortSignal): Promise<{ bytes: Uint8Array; mime: string }> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !hostAllowed(parsed.hostname, allowedHosts)) throw new Error(`${label} untrusted cover host`);
  const response = await fetcher(url, { signal, headers: { accept: 'image/webp,image/jpeg,image/png;q=0.9,*/*;q=0.1' } });
  if (!response.ok) throw new Error(`${label} cover HTTP ${response.status}`);
  if (Number(response.headers.get('content-length') || '0') > MAX_COVER_BYTES) throw new Error(`${label} cover too large`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.byteLength > MAX_COVER_BYTES) throw new Error(`${label} cover too large or empty`);
  return { bytes, mime: text(response.headers.get('content-type')).split(';')[0] || 'image/jpeg' };
}

/** Runs async work over items with bounded concurrency; one failing item never rejects the batch. */
export async function mapLimited<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R | null>): Promise<R[]> {
  const out: R[] = [];
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const item = items[cursor++]!;
      try { const result = await work(item); if (result) out.push(result); } catch { /* skip broken candidate */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => worker()));
  return out;
}
