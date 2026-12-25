import assert from 'node:assert/strict';
import test from 'node:test';
import { GogProvider } from '../dist/gog-provider.js';
import { RawgProvider } from '../dist/rawg-provider.js';
import { IgdbProvider, igdbQuote } from '../dist/igdb-provider.js';
import { createMetadataProviders } from '../dist/metadata-providers.js';
import { resolveMetadata } from '../dist/metadata.js';
import { downloadCover } from '../dist/provider-http.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const DESC = 'A long enough description of this game so that it passes the meaningful description gate.';

function res(body, { json = true, type = 'application/json', status = 200 } = {}) {
  const payload = json ? JSON.stringify(body) : body;
  return { ok: status < 400, status, headers: new Headers({ 'content-type': type }), text: async () => payload, arrayBuffer: async () => new Uint8Array(payload).buffer, json: async () => body };
}
const image = () => res(PNG, { json: false, type: 'image/png' });

function router(routes, seen = []) {
  return async (url, init = {}) => {
    seen.push({ url: String(url), init });
    for (const [pattern, handler] of routes) if (pattern.test(String(url))) return handler(String(url), init);
    return res({}, { status: 404 });
  };
}

test('GOG provider builds a windows candidate with description and trusted cover', async () => {
  const fetcher = router([
    [/catalog\.gog\.com/, () => res({ products: [
      { id: '1207658924', title: 'Test Quest', coverVertical: 'https://images.gog-statics.com/abc_cover.jpg', storeLink: 'https://www.gog.com/en/game/test_quest', releaseDate: '2015.05.19', genres: [{ name: 'RPG' }], operatingSystems: ['windows', 'linux'] },
      { id: '2', title: 'Linux Only', coverVertical: 'https://images.gog-statics.com/x.jpg', operatingSystems: ['linux'] },
      { id: '3', title: 'Evil Cover', coverVertical: 'https://evil.example.net/x.jpg', operatingSystems: ['windows'] }
    ] })],
    [/api\.gog\.com\/products\/1207658924/, () => res({ description: { full: DESC } })],
    [/api\.gog\.com\/products\/3/, () => res({ description: { full: DESC } })],
    [/images\.gog-statics\.com/, image]
  ]);
  const out = await new GogProvider(fetcher).search('Test Quest');
  assert.equal(out.length, 1);
  assert.equal(out[0].provider, 'gog');
  assert.equal(out[0].platform, 'windows');
  assert.deepEqual(out[0].genres, ['RPG']);
  assert.equal(out[0].sourceUrl, 'https://www.gog.com/en/game/test_quest');
});

test('RAWG provider keeps the API key out of errors and rejects non-PC and untrusted covers', async () => {
  const fetcher = router([
    [/api\.rawg\.io\/api\/games\?search/, () => res({ results: [
      { id: 10, slug: 'test-quest', name: 'Test Quest', released: '2015-05-19', background_image: 'https://media.rawg.io/media/x.jpg', genres: [{ name: 'Action' }], platforms: [{ platform: { slug: 'pc' } }] },
      { id: 11, slug: 'console-only', name: 'Console Only', background_image: 'https://media.rawg.io/media/y.jpg', platforms: [{ platform: { slug: 'xbox-one' } }] },
      { id: 12, slug: 'bad-host', name: 'Bad Host', background_image: 'https://evil.example.net/z.jpg', platforms: [{ platform: { slug: 'pc' } }] }
    ] })],
    [/api\.rawg\.io\/api\/games\/1[02]\?/, () => res({ description_raw: DESC })],
    [/media\.rawg\.io/, image]
  ]);
  const out = await new RawgProvider('SECRETKEY', fetcher).search('Test Quest');
  assert.equal(out.length, 1);
  assert.equal(out[0].sourceUrl, 'https://rawg.io/games/test-quest');
  const failing = new RawgProvider('SECRETKEY', async () => res({}, { status: 401 }));
  await assert.rejects(() => failing.search('x'), err => { assert.match(err.message, /RAWG HTTP 401/); assert.equal(err.message.includes('SECRETKEY'), false); return true; });
  assert.throws(() => new RawgProvider(''), /required/);
});

test('IGDB provider authenticates once, caches the token, escapes the query and maps fields', async () => {
  const seen = [];
  const fetcher = router([
    [/id\.twitch\.tv/, () => res({ access_token: 'tok123', expires_in: 3600 })],
    [/api\.igdb\.com/, () => res([
      { id: 1, name: 'Test Quest', summary: DESC, url: 'https://www.igdb.com/games/test-quest', first_release_date: 1431993600, cover: { image_id: 'co1abc' }, genres: [{ name: 'RPG' }], platforms: [{ slug: 'win' }], alternative_names: [{ name: 'TQ' }] },
      { id: 2, name: 'No Windows', summary: DESC, cover: { image_id: 'co2' }, platforms: [{ slug: 'ps4' }] },
      { id: 3, name: 'Bad Cover Id', summary: DESC, cover: { image_id: '../etc' }, platforms: [{ slug: 'win' }] }
    ])],
    [/images\.igdb\.com/, image]
  ], seen);
  const provider = new IgdbProvider('cid', 'csecret', fetcher);
  const first = await provider.search('Test "Quest"\\');
  await provider.search('again');
  assert.equal(first.length, 1);
  assert.deepEqual(first[0].aliases, ['TQ']);
  assert.equal(first[0].releaseDate, '2015-05-19');
  assert.equal(seen.filter(s => /id\.twitch\.tv/.test(s.url)).length, 1);
  const apiCall = seen.find(s => /api\.igdb\.com/.test(s.url));
  assert.equal(apiCall.init.headers.authorization, 'Bearer tok123');
  assert.ok(apiCall.init.body.includes('search "Test \\"Quest\\"\\\\"'));
  assert.equal(igdbQuote('a"b'), '"a\\"b"');
});

test('provider factory enables keyless sources and only adds keyed sources when credentials are valid', () => {
  assert.deepEqual(createMetadataProviders({}).map(p => p.id), ['steam', 'gog', 'pcgamingwiki']);
  assert.deepEqual(createMetadataProviders({ FORGE_RAWG_API_KEY: 'abc' }).map(p => p.id), ['steam', 'gog', 'pcgamingwiki', 'rawg']);
  assert.deepEqual(createMetadataProviders({ FORGE_IGDB_CLIENT_ID: 'a', FORGE_IGDB_CLIENT_SECRET: 'b' }).map(p => p.id), ['steam', 'gog', 'pcgamingwiki', 'igdb']);
  assert.deepEqual(createMetadataProviders({ FORGE_IGDB_CLIENT_ID: 'a' }).map(p => p.id), ['steam', 'gog', 'pcgamingwiki']);
  assert.deepEqual(createMetadataProviders({ FORGE_RAWG_API_KEY: 'has space' }).map(p => p.id), ['steam', 'gog', 'pcgamingwiki']);
});

test('cover download rejects http, credentials in URL and oversized files', async () => {
  const ok = async () => image();
  await assert.rejects(() => downloadCover(ok, 'T', 'http://images.igdb.com/a.jpg', ['images.igdb.com'], new AbortController().signal), /untrusted/);
  await assert.rejects(() => downloadCover(ok, 'T', 'https://u:p@images.igdb.com/a.jpg', ['images.igdb.com'], new AbortController().signal), /untrusted/);
  const big = async () => ({ ok: true, status: 200, headers: new Headers({ 'content-length': String(9 * 1024 * 1024) }), arrayBuffer: async () => new ArrayBuffer(8) });
  await assert.rejects(() => downloadCover(big, 'T', 'https://images.igdb.com/a.jpg', ['images.igdb.com'], new AbortController().signal), /too large/);
});

test('resolveMetadata merges sources: one failing provider is ignored and duplicates collapse', async () => {
  const good = { id: 'a', search: async () => [{ provider: 'a', title: 'Test Quest', description: DESC, genres: [], gameType: 'game', platform: 'windows', sourceUrl: 'https://example.com/a', cover: { bytes: new Uint8Array(PNG), mime: 'image/png' }, sourceConfidence: 0.9 }] };
  const dup = { id: 'b', search: async () => [{ ...(await good.search())[0], provider: 'b', sourceConfidence: 0.7 }] };
  const broken = { id: 'c', search: async () => { throw new Error('network down'); } };
  const result = await resolveMetadata('Test Quest', [broken, good, dup]);
  assert.equal(result.status, 'accepted');
  assert.equal(result.selected.provider, 'a');
  assert.equal(result.candidates.length, 1);
});

import { PcGamingWikiProvider, cargoLikeValue } from '../dist/pcgamingwiki-provider.js';
import { wikipediaIntro, stripDisambiguation, trimToSentences } from '../dist/wikipedia.js';

test('Wikipedia intro only uses an article whose title exactly matches the game', async () => {
  const body = { query: { pages: {
    '1': { title: 'Test Quest Online', index: 1, extract: 'An unrelated sequel article that must never supply a description for the original game.' },
    '2': { title: 'Test Quest (video game)', index: 2, extract: 'Test Quest is a role-playing video game released in 2015. Players explore a large open world and fight monsters.' }
  } } };
  const intro = await wikipediaIntro(router([[/wikipedia\.org/, () => res(body)]]), 'Test Quest');
  assert.ok(intro.startsWith('Test Quest is a role-playing video game'));
  assert.ok(intro.endsWith('(Source: Wikipedia, CC BY-SA 4.0)'));
  const none = await wikipediaIntro(router([[/wikipedia\.org/, () => res({ query: { pages: { '1': { title: 'Something Else', index: 1, extract: 'Not the game we asked about at all, so it is ignored.' } } } })]]), 'Test Quest');
  assert.equal(none, '');
  assert.equal(stripDisambiguation('Doom (2016 video game)'), 'Doom');
  assert.ok(trimToSentences('Sentence one is here. '.repeat(100)).length <= 1200);
});

test('PCGamingWiki provider maps Cargo rows, escapes the query and falls back safely', async () => {
  const seen = [];
  const fetcher = router([
    [/pcgamingwiki\.com\/w\/api\.php/, () => res({ cargoquery: [
      { title: { Page: 'Test Quest', Cover: 'https://images.pcgamingwiki.com/a/b/cover.jpg', Released: '2015-05-19', Genres: 'Genre:Action, RPG' } },
      { title: { Page: 'Evil Cover', Cover: 'https://evil.example.net/c.jpg', Released: '2015-05-19', Genres: 'Action' } },
      { title: { Page: 'No Windows Date', Cover: 'https://images.pcgamingwiki.com/c.jpg', Released: '' } }
    ] })],
    [/wikipedia\.org/, () => res({ query: { pages: { '1': { title: 'Test Quest (video game)', index: 1, extract: DESC } } } })],
    [/images\.pcgamingwiki\.com/, image]
  ], seen);
  const out = await new PcGamingWikiProvider(fetcher).search('Test "Quest" 100%_');
  assert.equal(out.length, 1);
  assert.equal(out[0].provider, 'pcgamingwiki');
  assert.deepEqual(out[0].genres, ['Action', 'RPG']);
  assert.equal(out[0].sourceUrl, 'https://www.pcgamingwiki.com/wiki/Test_Quest');
  assert.ok(out[0].description.includes('(Source: Wikipedia'));
  const cargo = decodeURIComponent(seen.find(s => /pcgamingwiki\.com\/w\/api\.php/.test(s.url)).url);
  assert.ok(!/[%_]\s*"|100%/.test(cargo.split('LIKE')[1].split('AND')[0].replace(/^ "%/, '').replace(/%" $/, '')), cargo);
  assert.equal(cargoLikeValue('a"b\\c%d_e'), 'a b c d e');
});

test('PCGamingWiki candidate without a Wikipedia description is kept but rejected by the gate', async () => {
  const fetcher = router([
    [/pcgamingwiki\.com\/w\/api\.php/, () => res({ cargoquery: [{ title: { Page: 'Obscure Game', Cover: 'https://images.pcgamingwiki.com/o.jpg', Released: '2010-01-01', Genres: '' } }] })],
    [/wikipedia\.org/, () => res({}, { status: 500 })],
    [/images\.pcgamingwiki\.com/, image]
  ]);
  const result = await resolveMetadata('Obscure Game', [new PcGamingWikiProvider(fetcher)]);
  assert.equal(result.status, 'rejected');
  assert.ok(result.reasons.includes('missing meaningful description'));
});
