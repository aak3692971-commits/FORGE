import type { MetadataCandidate, MetadataProvider } from './metadata.js';
import { downloadCover, fetchJson, mapLimited, text, withTimeout, type FetchLike } from './provider-http.js';

const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const API_URL = 'https://api.igdb.com/v4/games';
const COVER_HOSTS = ['images.igdb.com'];

interface TokenResponse { access_token?: string; expires_in?: number; }
interface IgdbGame { id?: number; name?: string; summary?: string; url?: string; first_release_date?: number; cover?: { image_id?: string }; genres?: Array<{ name?: string }>; platforms?: Array<{ slug?: string }>; alternative_names?: Array<{ name?: string }>; }

/** Escapes a title for an Apicalypse string literal. */
export function igdbQuote(value: string): string {
  return `"${value.replace(/[\u0000-\u001f]/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"').slice(0, 200)}"`;
}

/** IGDB via Twitch client credentials. The secret and bearer token stay inside this object. */
export class IgdbProvider implements MetadataProvider {
  readonly id = 'igdb';
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly clientId: string, private readonly clientSecret: string, private readonly fetcher: FetchLike = fetch, private readonly now: () => number = () => Date.now()) {
    if (!clientId || !clientSecret) throw new Error('IGDB client id and secret are required');
  }

  private async accessToken(signal: AbortSignal): Promise<string> {
    if (this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value;
    const body = new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, grant_type: 'client_credentials' }).toString();
    const result = await fetchJson<TokenResponse>(this.fetcher, 'IGDB auth', TOKEN_URL, signal, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    const value = text(result.access_token);
    if (!value) throw new Error('IGDB auth returned no token');
    this.token = { value, expiresAt: this.now() + Math.max(60, Number(result.expires_in) || 3600) * 1000 };
    return value;
  }

  async search(title: string, signal?: AbortSignal): Promise<MetadataCandidate[]> {
    const token = await this.accessToken(withTimeout(signal, 8000));
    const query = `search ${igdbQuote(title)}; fields name,summary,url,first_release_date,cover.image_id,genres.name,platforms.slug,alternative_names.name; where platforms.slug = "win" & cover != null; limit 6;`;
    const games = await fetchJson<IgdbGame[]>(this.fetcher, 'IGDB', API_URL, withTimeout(signal, 8000), { method: 'POST', body: query, headers: { 'client-id': this.clientId, authorization: `Bearer ${token}`, 'content-type': 'text/plain' } });
    const items = Array.isArray(games) ? games.slice(0, 6) : [];
    return mapLimited(items, 3, async (item): Promise<MetadataCandidate | null> => {
      const name = text(item.name);
      const imageId = text(item.cover?.image_id);
      const windows = Array.isArray(item.platforms) && item.platforms.some(p => p.slug === 'win');
      if (!name || !/^[a-z0-9]{1,40}$/i.test(imageId) || !windows) return null;
      const cover = await downloadCover(this.fetcher, 'IGDB', `https://images.igdb.com/igdb/image/upload/t_cover_big/${imageId}.jpg`, COVER_HOSTS, withTimeout(signal, 8000));
      const url = text(item.url);
      const released = typeof item.first_release_date === 'number' && Number.isFinite(item.first_release_date) ? new Date(item.first_release_date * 1000).toISOString().slice(0, 10) : undefined;
      return {
        provider: this.id,
        title: name,
        aliases: Array.isArray(item.alternative_names) ? item.alternative_names.map(a => text(a.name)).filter(Boolean).slice(0, 10) : undefined,
        description: text(item.summary),
        genres: Array.isArray(item.genres) ? item.genres.map(g => text(g.name)).filter(Boolean) : [],
        gameType: 'game',
        platform: 'windows',
        sourceUrl: /^https:\/\/www\.igdb\.com\//i.test(url) ? url : 'https://www.igdb.com/',
        cover,
        releaseDate: released,
        sourceConfidence: 0.85
      };
    });
  }
}
