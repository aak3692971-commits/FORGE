import type { MetadataCandidate, MetadataProvider } from './metadata.js';
import { downloadCover, fetchJson, mapLimited, text, withTimeout, type FetchLike } from './provider-http.js';

const API = 'https://api.rawg.io/api';
const COVER_HOSTS = ['media.rawg.io'];

interface SearchResponse { results?: Array<{ id?: number; slug?: string; name?: string; released?: string; background_image?: string; genres?: Array<{ name?: string }>; platforms?: Array<{ platform?: { slug?: string } }> }>; }
interface DetailResponse { description_raw?: string; description?: string; }

/** RAWG.io (requires a free API key). "PC" in RAWG means Windows/PC; the key is never put in errors or logs. */
export class RawgProvider implements MetadataProvider {
  readonly id = 'rawg';
  constructor(private readonly apiKey: string, private readonly fetcher: FetchLike = fetch) {
    if (!apiKey) throw new Error('RAWG API key is required');
  }

  async search(title: string, signal?: AbortSignal): Promise<MetadataCandidate[]> {
    const key = encodeURIComponent(this.apiKey);
    const url = `${API}/games?search=${encodeURIComponent(title)}&search_precise=true&page_size=6&key=${key}`;
    const result = await fetchJson<SearchResponse>(this.fetcher, 'RAWG', url, withTimeout(signal, 8000));
    const items = Array.isArray(result.results) ? result.results.slice(0, 6) : [];
    return mapLimited(items, 3, async (item): Promise<MetadataCandidate | null> => {
      const name = text(item.name);
      const slug = text(item.slug);
      const pc = Array.isArray(item.platforms) && item.platforms.some(p => p.platform?.slug === 'pc');
      if (!item.id || !name || !/^[a-z0-9-]{1,120}$/i.test(slug) || !item.background_image || !pc) return null;
      const details = await fetchJson<DetailResponse>(this.fetcher, 'RAWG', `${API}/games/${item.id}?key=${key}`, withTimeout(signal, 8000));
      const description = text(details.description_raw) || text(details.description);
      const cover = await downloadCover(this.fetcher, 'RAWG', item.background_image, COVER_HOSTS, withTimeout(signal, 8000));
      return {
        provider: this.id,
        title: name,
        description,
        genres: Array.isArray(item.genres) ? item.genres.map(g => text(g.name)).filter(Boolean) : [],
        gameType: 'game',
        platform: 'windows',
        sourceUrl: `https://rawg.io/games/${slug}`,
        cover,
        releaseDate: text(item.released),
        sourceConfidence: 0.75
      };
    });
  }
}
