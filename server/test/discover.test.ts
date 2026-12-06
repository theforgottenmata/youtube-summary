import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { parseTakeoutWatchHistory } from '../src/history/takeout.ts';
import { ImportService } from '../src/import/import-service.ts';
import { EmbeddingIndexer } from '../src/search/embedding-indexer.ts';
import { DiscoverRepository } from '../src/discover/discover-repository.ts';
import { DiscoverService } from '../src/discover/discover-service.ts';
import { sphericalKMeans } from '../src/discover/clustering.ts';
import { parseIsoDuration, YouTubeClient } from '../src/discover/youtube.ts';
import type { ClusterSample, TopicLabeler } from '../src/discover/labeler.ts';
import { createApp } from '../src/http/app.ts';
import { ConceptEmbedder, fixture, StubAnalyzer } from './helpers.ts';

const USER = 'local';
const NOW = new Date('2026-12-05T12:00:00Z');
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
  await db.exec(
    'truncate videos, library_items, analysis_runs, segments, watch_events, history_imports, video_embeddings, interest_profiles, recommendations cascade',
  );
});

/** Historie: hodně lezení (i nedávno), méně vaření, trochu investic. */
function history() {
  const items: unknown[] = [];
  const add = (prefix: string, words: string[], count: number, daysAgo: (i: number) => number) => {
    for (let i = 0; i < count; i++) {
      items.push({
        header: 'YouTube',
        title: `Watched ${words[i % words.length]} ${i}`,
        titleUrl: `https://www.youtube.com/watch?v=${prefix}${String(i).padStart(11 - prefix.length, '0')}`,
        subtitles: [{ name: `${prefix} kanál`, url: 'https://www.youtube.com/channel/UC1' }],
        time: new Date(NOW.getTime() - daysAgo(i) * 86_400_000).toISOString(),
      });
    }
  };
  add('CLIMB', ['Lezení na liště', 'Hangboard prsty trénink', 'Boulder technika úchop'], 40, (i) => i % 20);
  add('COOK', ['Recept na chleba', 'Pečení těsto doma', 'Vaření kuchyně rychle'], 25, (i) => 60 + i);
  add('MONEY', ['Investování do ETF', 'Akcie portfolio začátečník'], 12, (i) => 100 + i);
  return parseTakeoutWatchHistory(items);
}

const labeler: TopicLabeler = {
  name: 'test',
  async label(clusters: ClusterSample[]) {
    return clusters.map((c) => {
      const t = c.titles.join(' ').toLowerCase();
      const label = /lezen|hangboard|boulder/.test(t) ? 'Lezení' : /recept|pečen|vařen/.test(t) ? 'Pečení a vaření' : 'Investování';
      return { label, queries: [`${label} dotaz`] };
    });
  },
};

/** Napodobenina YouTube Data API: hledání a detaily videí. */
function fakeYouTube() {
  const videos: Record<string, { title: string; duration: string; live?: string; channel?: string }> = {
    NEWCLIMB001: { title: 'Nový hangboard trénink prstů', duration: 'PT12M30S' },
    NEWCLIMB002: { title: 'Boulder úchop na liště pro pokročilé', duration: 'PT25M' },
    NEWCLIMB003: { title: 'Lezení shorts', duration: 'PT45S' }, // Shorts → pryč
    NEWCLIMB004: { title: 'Živě: lezení', duration: 'P0D', live: 'live' }, // přenos → pryč
    NEWCOOK0001: { title: 'Kváskový chleba recept', duration: 'PT18M' },
    NEWMONEY001: { title: 'ETF investování 2027', duration: 'PT14M' },
  };
  const calls: string[] = [];
  const fetchImpl = (async (input: string) => {
    const url = new URL(input);
    calls.push(url.pathname);
    if (url.pathname.endsWith('/search')) {
      const q = url.searchParams.get('q') ?? '';
      const ids = q.startsWith('Lezení')
        ? ['NEWCLIMB001', 'NEWCLIMB002', 'NEWCLIMB003', 'NEWCLIMB004', 'CLIMB000000'] // poslední už viděl
        : q.startsWith('Pečení')
          ? ['NEWCOOK0001']
          : ['NEWMONEY001'];
      return Response.json({ items: ids.map((videoId) => ({ id: { kind: 'youtube#video', videoId } })) });
    }
    const ids = (url.searchParams.get('id') ?? '').split(',');
    return Response.json({
      items: ids
        .filter((id) => videos[id])
        .map((id) => ({
          id,
          snippet: {
            title: videos[id]!.title,
            channelTitle: 'Kanál',
            channelId: `UC${id}`,
            description: videos[id]!.title,
            publishedAt: '2026-11-01T00:00:00Z',
            liveBroadcastContent: videos[id]!.live ?? 'none',
            thumbnails: { medium: { url: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } },
          },
          contentDetails: { duration: videos[id]!.duration },
          statistics: { viewCount: '12345' },
        })),
    });
  }) as unknown as typeof fetch;
  return { calls, client: new YouTubeClient({ apiKey: 'yt-key', fetchImpl }) };
}

async function setup() {
  await repo.importWatchHistory(USER, 'historie', history());
  const embedder = new ConceptEmbedder();
  const indexer = new EmbeddingIndexer({ repository: repo, embedder, discover: discoverRepo });
  await indexer.runOnce();
  const yt = fakeYouTube();
  const discover = new DiscoverService({ discover: discoverRepo, embedder, youtube: yt.client, labeler, now: () => NOW, windowDays: 365 });
  return { embedder, indexer, discover, yt };
}

describe('Objevuj', () => {
  test('embeddingy názvů z celé historie (i bez analýzy)', async () => {
    const { embedder } = await setup();
    assert.deepEqual(await discoverRepo.videoEmbeddingStats(USER, embedder.model), { embedded: 77, total: 77 });
  });

  test('profil: témata podle historie, největší a nedávné téma první', async () => {
    const { discover } = await setup();
    const result = await discover.refresh(USER);
    assert.ok(result.topics >= 3);
    const state = await discover.state(USER);
    assert.equal(state.topics[0]!.label, 'Lezení');
    assert.ok(state.topics[0]!.recentShare > 0.9, 'v posledních 30 dnech jen lezení');
    assert.deepEqual(new Set(state.topics.map((t) => t.label)), new Set(['Lezení', 'Pečení a vaření', 'Investování']));
    assert.ok(state.topics[0]!.examples.every((e) => /liště|Hangboard|Boulder/.test(e.title ?? '')));
  });

  test('doporučení: jen nová, bez Shorts, přenosů a už viděných; s důvodem; kvóta', async () => {
    const { discover, yt } = await setup();
    const result = await discover.refresh(USER);
    const state = await discover.state(USER);
    const all = state.topics.flatMap((t) => t.recommendations.map((r) => ({ topic: t.label, ...r })));
    const ids = all.map((r) => r.youtubeId).sort();
    assert.deepEqual(ids, ['NEWCLIMB001', 'NEWCLIMB002', 'NEWCOOK0001', 'NEWMONEY001']);
    assert.equal(all.find((r) => r.youtubeId === 'NEWCOOK0001')!.topic, 'Pečení a vaření');
    const climb = all.find((r) => r.youtubeId === 'NEWCLIMB001')!;
    assert.match(climb.reason?.title ?? '', /Hangboard|liště|Boulder/);
    assert.equal(climb.durationS, 750);
    assert.equal(result.quotaUsed, result.topics * 100 + 1, 'dotaz = 100 jednotek, detail = 1');
    assert.ok(yt.calls.every((p) => p.startsWith('/youtube/v3/')));
  });

  test('zamítnuté doporučení se po obnovení nevrátí; analýza ho přidá do knihovny', async () => {
    const { discover } = await setup();
    await discover.refresh(USER);
    let state = await discover.state(USER);
    const climb = state.topics[0]!.recommendations;
    await discover.dismiss(USER, climb.find((r) => r.youtubeId === 'NEWCLIMB001')!.id);
    await discover.refresh(USER);
    state = await discover.state(USER);
    assert.ok(!state.topics.flatMap((t) => t.recommendations).some((r) => r.youtubeId === 'NEWCLIMB001'));

    // Přes HTTP: analýza doporučení → video v knihovně a běh analýzy.
    const analyzer = new StubAnalyzer(fixture('api-generate-content.synthetic.json'));
    const service = new ImportService({ repository: repo, analyzer });
    const server = createApp({ service, repository: repo, discover, userId: USER, model: 'stub', staticDir: null });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const rec = state.topics.flatMap((t) => t.recommendations).find((r) => r.youtubeId === 'NEWCLIMB002')!;
      const res = await fetch(`${base}/api/discover/recommendations/${rec.id}/analyze`, { method: 'POST' });
      const body = (await res.json()) as any;
      assert.equal(res.status, 202);
      assert.equal(body.video.youtubeId, 'NEWCLIMB002');
      await service.whenIdle();
      const after = (await (await fetch(`${base}/api/discover`)).json()) as any;
      const same = after.topics.flatMap((t: any) => t.recommendations).find((r: any) => r.youtubeId === 'NEWCLIMB002');
      assert.equal(same.status, 'opened');
      assert.equal(same.libraryVideoId, body.video.id);
    } finally {
      server.close();
    }
  });

  test('výchozí profil je z aktuálního sledování (30 dní); starší témata se neukazují', async () => {
    const { embedder, yt } = await setup();
    const current = new DiscoverService({ discover: discoverRepo, embedder, youtube: yt.client, labeler, now: () => NOW });
    await current.refresh(USER);
    const state = await current.state(USER);
    assert.equal(state.profile?.windowDays, 30);
    assert.deepEqual(state.topics.map((t) => t.label), ['Lezení']);
    assert.ok(state.topics[0]!.recommendations.every((r) => r.youtubeId.startsWith('NEWCLIMB')));
  });

  test('málo aktuálních videí: okno se prodlouží', async () => {
    const { embedder, yt } = await setup();
    // Za 60 dní od teď je posledních 30 dní prázdných → 90 dní (vaření) a dál.
    const later = new DiscoverService({
      discover: discoverRepo, embedder, youtube: yt.client, labeler,
      now: () => new Date(NOW.getTime() + 60 * 86_400_000),
    });
    await later.refresh(USER);
    const state = await later.state(USER);
    assert.equal(state.profile?.windowDays, 90);
  });

  test('plánovač: obnoví jen po nových zhlédnutích a nejdřív po 6 h', async () => {
    const { embedder } = await setup();
    let clock = NOW;
    const svc = new DiscoverService({ discover: discoverRepo, embedder, youtube: null, labeler, now: () => clock });
    await svc.refreshIfStale(USER);
    const first = (await svc.state(USER)).profile!.createdAt;
    clock = new Date(NOW.getTime() + 7 * 3_600_000);
    await svc.refreshIfStale(USER);
    assert.equal((await svc.state(USER)).profile!.createdAt.getTime(), first.getTime(), 'bez nových zhlédnutí nic');
  });

  test('málo dat: srozumitelná chyba; bez YouTube klíče aspoň profil', async () => {
    const embedder = new ConceptEmbedder();
    const empty = new DiscoverService({ discover: discoverRepo, embedder, youtube: null, labeler, now: () => NOW, windowDays: 365 });
    await assert.rejects(empty.refresh(USER), { code: 'NOT_ENOUGH_DATA' });
    await setup();
    const result = await empty.refresh(USER);
    assert.ok(result.topics >= 3);
    assert.equal(result.recommendations, 0);
  });
});

describe('pomocné funkce', () => {
  test('ISO délka videa', () => {
    assert.equal(parseIsoDuration('PT1H2M3S'), 3723);
    assert.equal(parseIsoDuration('PT45S'), 45);
    assert.equal(parseIsoDuration('P1DT1S'), 86401);
    assert.equal(parseIsoDuration('nesmysl'), null);
  });

  test('k-means oddělí dvě skupiny a je deterministický', () => {
    const a = [1, 0, 0];
    const b = [0, 1, 0];
    const vectors = [a, a, a, b, b, [0.9, 0.1, 0].map((x) => x / Math.hypot(0.9, 0.1))];
    const r1 = sphericalKMeans(vectors, vectors.map(() => 1), 2);
    const r2 = sphericalKMeans(vectors, vectors.map(() => 1), 2);
    assert.deepEqual(r1.assignment, r2.assignment);
    assert.equal(new Set(r1.assignment.slice(0, 3)).size, 1);
    assert.equal(r1.assignment[5], r1.assignment[0]);
    assert.notEqual(r1.assignment[3], r1.assignment[0]);
  });
});

describe('pojmenování témat přes Gemini', () => {
  test('požadavek se strukturovaným výstupem; chybějící téma doplní klíčová slova', async () => {
    const { GeminiClient } = await import('../src/gemini/client.ts');
    const { GeminiTopicLabeler } = await import('../src/discover/labeler.ts');
    let sent: any;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      const payload = { topics: [{ index: 0, label: 'Lezecký trénink', queries: ['hangboard training', 'finger strength climbing'] }] };
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }] });
    }) as unknown as typeof fetch;
    const labeler = new GeminiTopicLabeler(new GeminiClient({ apiKey: 'k', model: 'm', fetchImpl }));
    const labels = await labeler.label([
      { titles: ['Hangboard 1', 'Hangboard 2'], channels: ['A', 'B'] },
      { titles: ['Kváskový chleba', 'Chleba doma'], channels: ['C', 'D'] },
    ]);
    assert.equal(sent.generationConfig.responseMimeType, 'application/json');
    assert.match(sent.contents[0].parts[0].text, /Skupina 1:\n- Kváskový chleba \(C\)/);
    assert.deepEqual(labels[0], { label: 'Lezecký trénink', queries: ['hangboard training', 'finger strength climbing'] });
    assert.match(labels[1]!.label, /^Chleba, kváskový/);
  });
});

test('stejně pojmenovaná témata se sloučí (váha, příklady, střed)', async () => {
  const { mergeSameLabels } = await import('../src/discover/discover-service.ts');
  const base = { queries: ['q'], recentShare: 0.1, videoCount: 5, exampleVideoIds: ['a'] };
  const merged = mergeSameLabels([
    { ...base, label: 'Pečení', weight: 0.2, centroid: [1, 0] },
    { ...base, label: 'Lezení', weight: 0.5, centroid: [0, 1] },
    { ...base, label: 'pečení', weight: 0.4, centroid: [1, 0], queries: ['jiný'], exampleVideoIds: ['b'] },
  ]);
  assert.deepEqual(merged.map((t) => t.label), ['Pečení', 'Lezení']);
  assert.ok(Math.abs(merged[0]!.weight - 0.6) < 1e-9);
  assert.deepEqual(merged[0]!.queries, ['q', 'jiný']);
  assert.deepEqual(merged[0]!.exampleVideoIds, ['a', 'b']);
  assert.equal(merged[0]!.videoCount, 10);
});
