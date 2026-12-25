import type { MetadataCandidate, MetadataProvider } from './metadata.js';
import { downloadCover, fetchJson, mapLimited, text, withTimeout, type FetchLike } from './provider-http.js';
import { wikipediaIntro } from './wikipedia.js';

const API = 'https://www.pcgamingwiki.com/w/api.php';
const COVER_HOSTS = ['pcgamingwiki.com'];

interface CargoResponse { cargoquery?: Array<{ title?: { Page?: string; Cover?: string; Released?: string; Genres?: string } }>; }

/** Escapes a title for a Cargo `LIKE "%…%"` clause: quotes, backslashes and the LIKE wildcards. */
export function cargoLikeValue(value: string): string {
  return value.replace(/[\u0000-\u001f]/g, ' ').replace(/[\\"]/g, ' ').replace(/[%_]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

function cleanGenre(raw: string): string {
  return raw.replace(/^genre:/i, '').trim();
}

/**
 * PCGamingWiki (Windows-focused, keyless). Windows support is the presence of a Windows release date.
 * The wiki has no prose description field, so the description comes from a title-exact Wikipedia intro.
 * PCGamingWiki text/data is CC BY-NC-SA: every candidate links back to its wiki page via sourceUrl.
 */
export class PcGamingWikiProvider implements MetadataProvider {
  readonly id = 'pcgamingwiki';
  constructor(private readonly fetcher: FetchLike = fetch) {}

  async search(title: string, signal?: AbortSignal): Promise<MetadataCandidate[]> {
    const needle = cargoLikeValue(title);
    if (!needle) return [];
    const fields = 'Infobox_game._pageName=Page,Infobox_game.Cover_URL=Cover,Infobox_game.Released_Windows=Released,Infobox_game.Genres=Genres';
    const where = `Infobox_game._pageName LIKE "%${needle}%" AND Infobox_game.Released_Windows IS NOT NULL AND Infobox_game.Cover_URL IS NOT NULL`;
    const url = `${API}?action=cargoquery&format=json&limit=6&tables=Infobox_game&fields=${encodeURIComponent(fields)}&where=${encodeURIComponent(where)}`;
    const result = await fetchJson<CargoResponse>(this.fetcher, 'PCGamingWiki', url, withTimeout(signal, 8000));
    const rows = Array.isArray(result.cargoquery) ? result.cargoquery.slice(0, 6) : [];
    return mapLimited(rows, 3, async (row): Promise<MetadataCandidate | null> => {
      const t = row.title;
      const page = text(t?.Page);
      const coverUrl = text(t?.Cover);
      const released = text(t?.Released);
      if (!page || !coverUrl || !released) return null;
      const [cover, description] = await Promise.all([
        downloadCover(this.fetcher, 'PCGamingWiki', coverUrl, COVER_HOSTS, withTimeout(signal, 8000)),
        wikipediaIntro(this.fetcher, page, signal).catch(() => '')
      ]);
      return {
        provider: this.id,
        title: page,
        description,
        genres: text(t?.Genres).split(',').map(cleanGenre).filter(Boolean),
        gameType: 'game',
        platform: 'windows',
        sourceUrl: `https://www.pcgamingwiki.com/wiki/${encodeURIComponent(page.replace(/ /g, '_'))}`,
        cover,
        releaseDate: released,
        sourceConfidence: 0.8
      };
    });
  }
}
