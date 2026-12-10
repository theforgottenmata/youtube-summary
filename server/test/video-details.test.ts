import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { parseTakeoutWatchHistory } from '../src/history/takeout.ts';
import { DiscoverRepository } from '../src/discover/discover-repository.ts';
import { cleanDescription, detailsSummary, VideoDetailsFetcher } from '../src/discover/video-details.ts';
import { YouTubeClient } from '../src/discover/youtube.ts';
import { EmbeddingIndexer } from '../src/search/embedding-indexer.ts';
import { ConceptEmbedder } from './helpers.ts';

const USER = 'local';
let db: PGlite;
let repo: Repository;
let discoverRepo: DiscoverRepository;

before(async () => {
  db = await openDatabase(null);
  repo = new Repository(db);
  discoverRepo = new DiscoverRepository(db);
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec('truncate videos, library_items, watch_events, history_imports, video_embeddings cascade');
});

describe('čištění popisu', () => {
  test('vynechá odkazy, sítě, sponzory, kapitoly a hashtagy', () => {
    const text = [
      'Dnes trénujeme sílu prstů na hangboardu: 7 s visy, 3 minuty pauza.',
      '',
      '00:00 Úvod',
      '01:23 Rozcvička',
      '► Instagram: https://instagram.com/lezec',
      'Sponzor videa: Firma X, použij kód LEZ10 pro slevu',
      'Více na https://example.com/plan a mail@example.com',
      '#lezeni #hangboard',
      '🔥🔥🔥',
    ].join('\n');
    assert.equal(cleanDescription(text), 'Dnes trénujeme sílu prstů na hangboardu: 7 s visy, 3 minuty pauza. Více na a');
  });

  test('zkrátí na hranici slova a prázdný popis vrátí prázdný', () => {
    const long = 'slovo '.repeat(200);
    const out = cleanDescription(long, 50);
    assert.ok(out.length <= 50 && out.endsWith('slovo'));
    assert.equal(cleanDescription(null), '');
    assert.equal(cleanDescription('Přelez 9b+ za $25 🔥🧗'), 'Přelez 9b+ za $25', 'plus a měna zůstanou, emoji ne');
    assert.equal(cleanDescription('https://x.cz\n#tag'), '');
  });

  test('souhrn: kategorie, štítky bez duplicit, popis', () => {
    assert.equal(
      detailsSummary({ categoryId: '26', tags: ['jeans', 'jeans', 'DIY', 'x'], description: 'Jak zúžit džíny doma.' }),
      'Kategorie: Návody a styl\nŠtítky: jeans, DIY\nPopis: Jak zúžit džíny doma.',
    );
    assert.equal(detailsSummary({ categoryId: '999', tags: [], description: '' }), null);
  });
});

function fakeYouTube() {
  const calls: string[][] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = new URL(String(input));
    const ids = (url.searchParams.get('id') ?? '').split(',');
    calls.push(ids);
    return Response.json({
      items: ids
        .filter((id) => !id.startsWith('GONE'))
        .map((id) => ({
          id,
          snippet: {
            title: 'x',
            channelTitle: 'Kanál',
            categoryId: id.startsWith('VAGUE') ? '17' : '24',
            tags: id.startsWith('VAGUE') ? ['hangboard', 'lezení'] : [],
            description: id.startsWith('VAGUE') ? 'Trénink prstů na liště.\u0000\nhttps://shop.example.com' : '',
            publishedAt: '2026-09-01T10:00:00Z',
            thumbnails: {},
          },
          contentDetails: { duration: 'PT10M' },
          statistics: { viewCount: '1234567' },
        })),
    });
  }) as unknown as typeof fetch;
  return { calls, client: new YouTubeClient({ apiKey: 'yt-key', fetchImpl }) };
}

function history(count: number) {
  const items: unknown[] = [];
  for (let i = 0; i < count; i++) {
    const prefix = i === 0 ? 'GONE' : 'VAGUE';
    items.push({
      header: 'YouTube',
      title: `Watched Neuvěřitelný den ${i}`,
      titleUrl: `https://www.youtube.com/watch?v=${prefix}${String(i).padStart(11 - prefix.length, '0')}`,
      subtitles: [{ name: 'Někdo', url: 'https://www.youtube.com/channel/UC1' }],
      time: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
    });
  }
  return parseTakeoutWatchHistory(items);
}

describe('detaily videí a embedding obsahu', () => {
  test('stáhne detaily po 50, nedostupné označí, a embedding pak zachytí obsah z popisu', async () => {
    await repo.importWatchHistory(USER, 'historie', history(60));
    const yt = fakeYouTube();
    const embedder = new ConceptEmbedder();
    const details = new VideoDetailsFetcher({ discover: discoverRepo, youtube: yt.client });
    const indexer = new EmbeddingIndexer({ repository: repo, embedder, discover: discoverRepo, details });
    await indexer.runOnce();

    assert.deepEqual(yt.calls.map((c) => c.length), [50, 10]);
    assert.deepEqual(await discoverRepo.videoDetailsStats(USER), { fetched: 60, total: 60 });
    const { rows } = await db.query<{ available: boolean; summary: string | null }>(
      `select vd.available, vd.summary from video_details vd join videos v on v.id = vd.video_id order by v.youtube_id`,
    );
    assert.equal(rows.filter((r) => !r.available).length, 1);
    assert.equal(rows.at(-1)!.summary, 'Kategorie: Sport\nŠtítky: hangboard, lezení\nPopis: Trénink prstů na liště.');
    const { rows: stats } = await db.query<{ duration_s: number; published_at: Date; view_count: string }>(
      `select duration_s, published_at, view_count from video_details where available limit 1`,
    );
    assert.deepEqual(
      [stats[0]!.duration_s, stats[0]!.published_at.toISOString(), Number(stats[0]!.view_count)],
      [600, '2026-09-01T10:00:00.000Z', 1234567],
      'délka, datum vydání a zhlédnutí z YouTube',
    );

    // Název sám o lezení nic neříká; embedding s popisem leží v konceptu lezení.
    const { rows: emb } = await db.query<{ embedding: string }>(
      `select e.embedding::text as embedding from video_embeddings e join videos v on v.id = e.video_id where v.youtube_id like 'VAGUE%' limit 1`,
    );
    const vector = JSON.parse(emb[0]!.embedding) as number[];
    assert.ok(vector[0]! > 0.5, `koncept lezení: ${vector[0]}`);

    // Druhý běh nic nestahuje ani nepřepočítává.
    const before = embedder.documents;
    await indexer.runOnce();
    assert.equal(yt.calls.length, 2);
    assert.equal(embedder.documents, before);
  });

  test('video, které nejde uložit, frontu nezasekne', async () => {
    await repo.importWatchHistory(USER, 'historie', history(3));
    const yt = fakeYouTube();
    let failures = 0;
    const flaky = Object.create(discoverRepo) as DiscoverRepository;
    flaky.saveVideoDetails = async (items) => {
      if (items.some((i) => i.summary?.includes('lezení')) && failures++ < 2) throw new Error('nečekaný znak');
      return discoverRepo.saveVideoDetails(items);
    };
    flaky.listVideosNeedingDetails = (limit) => discoverRepo.listVideosNeedingDetails(limit);
    await new VideoDetailsFetcher({ discover: flaky, youtube: yt.client }).runOnce();
    assert.deepEqual(await discoverRepo.videoDetailsStats(USER), { fetched: 3, total: 3 });
  });

  test('chyba YouTube (kvóta) nezastaví embeddingy názvů', async () => {
    await repo.importWatchHistory(USER, 'historie', history(3));
    const failing = new YouTubeClient({
      apiKey: 'k',
      fetchImpl: (async () => Response.json({ error: { errors: [{ reason: 'quotaExceeded' }], message: 'x' } }, { status: 403 })) as unknown as typeof fetch,
    });
    const embedder = new ConceptEmbedder();
    const indexer = new EmbeddingIndexer({
      repository: repo,
      embedder,
      discover: discoverRepo,
      details: new VideoDetailsFetcher({ discover: discoverRepo, youtube: failing }),
    });
    await indexer.runOnce();
    assert.deepEqual(await discoverRepo.videoEmbeddingStats(USER, embedder.model), { embedded: 3, total: 3 });
    assert.deepEqual(await discoverRepo.videoDetailsStats(USER), { fetched: 0, total: 3 });
  });
});
