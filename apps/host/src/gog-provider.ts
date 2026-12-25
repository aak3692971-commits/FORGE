import type { MetadataCandidate, MetadataProvider } from './metadata.js';
import { downloadCover, fetchJson, mapLimited, text, withTimeout, type FetchLike } from './provider-http.js';

const CATALOG_URL = 'https://catalog.gog.com/v1/catalog';
const PRODUCT_URL = 'https://api.gog.com/products';
const COVER_HOSTS = ['gog-statics.com', 'gog.com'];

interface CatalogResponse { products?: Array<{ id?: string | number; title?: string; coverHorizontal?: string; coverVertical?: string; storeLink?: string; releaseDate?: string; genres?: Array<{ name?: string }>; operatingSystems?: string[]; productType?: string }>; }
interface ProductResponse { description?: { lead?: string; full?: string }; }

/** GOG catalog search (no API key). Windows support is taken from the catalog's operatingSystems field. */
export class GogProvider implements MetadataProvider {
  readonly id = 'gog';
  constructor(private readonly fetcher: FetchLike = fetch) {}

  async search(title: string, signal?: AbortSignal): Promise<MetadataCandidate[]> {
    const url = `${CATALOG_URL}?limit=6&query=${encodeURIComponent(`like:${title}`)}&productType=${encodeURIComponent('in:game')}&locale=en-US`;
    const result = await fetchJson<CatalogResponse>(this.fetcher, 'GOG', url, withTimeout(signal, 8000));
    const products = Array.isArray(result.products) ? result.products.slice(0, 6) : [];
    return mapLimited(products, 3, async (item): Promise<MetadataCandidate | null> => {
      const id = String(item.id ?? '').trim();
      const name = text(item.title);
      const coverUrl = text(item.coverVertical) || text(item.coverHorizontal);
      const windows = Array.isArray(item.operatingSystems) && item.operatingSystems.some(os => String(os).toLowerCase() === 'windows');
      if (!/^\d{1,12}$/.test(id) || !name || !coverUrl || !windows) return null;
      const details = await fetchJson<ProductResponse>(this.fetcher, 'GOG', `${PRODUCT_URL}/${id}?expand=description&locale=en-US`, withTimeout(signal, 8000));
      const description = text(details.description?.full) || text(details.description?.lead);
      const cover = await downloadCover(this.fetcher, 'GOG', coverUrl, COVER_HOSTS, withTimeout(signal, 8000));
      const store = text(item.storeLink);
      return {
        provider: this.id,
        title: name,
        description,
        genres: Array.isArray(item.genres) ? item.genres.map(g => text(g.name)).filter(Boolean) : [],
        gameType: 'game',
        platform: 'windows',
        sourceUrl: /^https:\/\/www\.gog\.com\//i.test(store) ? store : 'https://www.gog.com/',
        cover,
        releaseDate: text(item.releaseDate),
        sourceConfidence: 0.8
      };
    });
  }
}
