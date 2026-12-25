import type { MetadataProvider } from './metadata.js';
import { SteamStoreProvider } from './steam-provider.js';
import { GogProvider } from './gog-provider.js';
import { RawgProvider } from './rawg-provider.js';
import { IgdbProvider } from './igdb-provider.js';
import { PcGamingWikiProvider } from './pcgamingwiki-provider.js';
import type { FetchLike } from './provider-http.js';

function credential(raw: string | undefined): string {
  const value = (raw ?? '').trim();
  return value.length > 0 && value.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(value) ? value : '';
}

/**
 * Builds the enabled metadata sources. Steam, GOG and PCGamingWiki need no key. RAWG and IGDB turn on only when their
 * credentials are present in the host environment (FORGE_RAWG_API_KEY; FORGE_IGDB_CLIENT_ID + FORGE_IGDB_CLIENT_SECRET).
 */
export function createMetadataProviders(env: Record<string, string | undefined> = process.env, fetcher?: FetchLike): MetadataProvider[] {
  const providers: MetadataProvider[] = [new SteamStoreProvider(fetcher), new GogProvider(fetcher), new PcGamingWikiProvider(fetcher)];
  const rawgKey = credential(env.FORGE_RAWG_API_KEY);
  if (rawgKey) providers.push(new RawgProvider(rawgKey, fetcher));
  const igdbId = credential(env.FORGE_IGDB_CLIENT_ID);
  const igdbSecret = credential(env.FORGE_IGDB_CLIENT_SECRET);
  if (igdbId && igdbSecret) providers.push(new IgdbProvider(igdbId, igdbSecret, fetcher));
  return providers;
}
