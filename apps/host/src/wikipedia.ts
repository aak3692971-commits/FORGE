import { normalizeTitle } from './metadata.js';
import { fetchJson, text, withTimeout, type FetchLike } from './provider-http.js';

const API = 'https://en.wikipedia.org/w/api.php';
const MAX_CHARS = 1200;

interface WikiResponse { query?: { pages?: Record<string, { title?: string; index?: number; extract?: string }> }; }

/** Trims to whole sentences within the limit. */
export function trimToSentences(value: string, max = MAX_CHARS): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > 200 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

/** Removes a trailing disambiguation such as " (video game)" or " (2015 video game)". */
export function stripDisambiguation(title: string): string {
  return title.replace(/\s*\((?:[^()]*\s)?(?:video\s)?game\)\s*$/i, '').trim();
}

/**
 * Intro text for a game from English Wikipedia. Only an article whose title exactly matches the requested
 * game (ignoring a "(video game)" suffix) is used, so a wrong article can never supply a description.
 * Returns '' when nothing safe is found.
 */
export async function wikipediaIntro(fetcher: FetchLike, title: string, signal?: AbortSignal): Promise<string> {
  const query = `${title} video game`;
  const url = `${API}?action=query&format=json&generator=search&gsrlimit=4&gsrsearch=${encodeURIComponent(query)}&prop=extracts&exintro=1&explaintext=1&exlimit=4&redirects=1`;
  const data = await fetchJson<WikiResponse>(fetcher, 'Wikipedia', url, withTimeout(signal, 8000));
  const pages = Object.values(data.query?.pages ?? {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
  const wanted = normalizeTitle(stripDisambiguation(title));
  for (const page of pages) {
    const pageTitle = text(page.title);
    const extract = text(page.extract);
    if (!extract || normalizeTitle(stripDisambiguation(pageTitle)) !== wanted) continue;
    return `${trimToSentences(extract)} (Source: Wikipedia, CC BY-SA 4.0)`;
  }
  return '';
}
