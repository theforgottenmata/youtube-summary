import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { parseTakeoutWatchHistory } from '../src/history/takeout.ts';
import { EmbeddingIndexer } from '../src/search/embedding-indexer.ts';
import { DiscoverRepository } from '../src/discover/discover-repository.ts';
import { YouTubeClient } from '../src/discover/youtube.ts';
import type { ClusterSample, TopicLabeler } from '../src/discover/labeler.ts';
import { GeminiClient } from '../src/gemini/client.ts';
import { OverviewRepository } from '../src/overview/overview-repository.ts';
import { OverviewService } from '../src/overview/overview-service.ts';
import { channelKeyFromUrl, FeedRepository } from '../src/feed/feed-repository.ts';
import { FeedService, stepReasons } from '../src/feed/feed-service.ts';
import { diversify, goalMatch, relevance, scoreItem, withLearningShare } from '../src/feed/scoring.ts';
import { ImportService } from '../src/import/import-service.ts';
import { createApp } from '../src/http/app.ts';
import { ConceptEmbedder, StubAnalyzer } from './helpers.ts';

const USER = 'local';
const NOW = new Date('2026-12-05T12:00:00Z');
const DAY = 86_400_000;
const HOUR_MS = 3_600_000;
const CLIMB_CH = 'UCclimbclimbclimbclimbcl'; // 24 znaků
const MONEY_CH = 'UCmoneymoneymoneymoneymo';
const COOK_CH = 'UCcookcookcookcookcookco';

let db: PGlite;
let repo: Repository;
let feedRepo: FeedRepository;

before(async () => {
  db = await openDatabase(null);
  repo = new Repository(db);
  feedRepo = new FeedRepository(db);
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec(
    `truncate videos, library_items, analysis_runs, watch_events, history_imports, video_embeddings, overview_profiles,
     knowledge_cards, interest_profiles, recommendations, feed_items, feed_channels, feed_channel_blocks, watch_progress, intent_searches, feed_settings, feed_topic_queries, topic_kind_choices, learning_goals cascade`,
  );
});

/** Lezení hodně a pořád (kanál přes UC…), investice méně, vaření přes @handle a dávno. */
function history() {
  const items: unknown[] = [];
  const add = (prefix: string, words: string[], count: number, channelUrl: string, daysAgo: (i: number) => number) => {
    for (let i = 0; i < count; i++) {
      items.push({
        header: 'YouTube',
        title: `Watched ${words[i % words.length]} ${i}`,
        titleUrl: `https://www.youtube.com/watch?v=${prefix}${String(i).padStart(11 - prefix.length, '0')}`,
        subtitles: [{ name: `${prefix} kanál`, url: channelUrl }],
        time: new Date(NOW.getTime() - daysAgo(i) * DAY).toISOString(),
      });
    }
  };
  add('CLIMB', ['Lezení na liště', 'Hangboard prsty trénink', 'Boulder technika úchop'], 40, `https://www.youtube.com/channel/${CLIMB_CH}`, (i) => 1 + i * 5);
  add('MONEY', ['Investování do ETF', 'Akcie portfolio začátečník'], 15, `https://www.youtube.com/channel/${MONEY_CH}`, (i) => 3 + i * 6);
  add('COOK', ['Recept na chleba', 'Pečení těsto doma'], 12, 'https://www.youtube.com/@pekar', (i) => 300 + i * 10);
  return parseTakeoutWatchHistory(items);
}

const labeler: TopicLabeler = {
  name: 'test',
  async label(clusters: ClusterSample[]) {
    return clusters.map((c) => {
      const t = c.titles.join(' ').toLowerCase();
      const label = /lezen|hangboard|boulder/.test(t) ? 'Lezení' : /recept|pečen/.test(t) ? 'Pečení' : 'Investování';
      return { label, queries: [label] };
    });
  },
};

type FakeVideo = { title: string; channel: string; duration: string; published: string; views?: number; likes?: number; live?: boolean };
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY).toISOString();

function fakeYouTube() {
  const videos: Record<string, FakeVideo> = {
    NEWCLIMB001: { title: 'Hangboard trénink prstů pro pokročilé', channel: CLIMB_CH, duration: 'PT14M', published: iso(1), views: 50_000, likes: 2500 },
    NEWCLIMB002: { title: 'Boulder úchop na liště', channel: CLIMB_CH, duration: 'PT20M', published: iso(10), views: 30_000 },
    NEWCLIMB003: { title: 'Lezení shorts', channel: CLIMB_CH, duration: 'PT40S', published: iso(2) }, // Shorts
    NEWCLIMB004: { title: 'Lezení na liště staré', channel: CLIMB_CH, duration: 'PT10M', published: iso(100) }, // staré
    NEWMONEY001: { title: 'ETF investování 2027', channel: MONEY_CH, duration: 'PT12M', published: iso(4), views: 8000 },
    NEWCOOK0001: { title: 'Kváskový chleba recept', channel: COOK_CH, duration: 'PT16M', published: iso(5), views: 9000 },
    FILMING0001: { title: 'Jak začít natáčet videa na mobil', channel: 'UCfilmfilmfilmfilmfilmfi', duration: 'PT11M', published: iso(30), views: 900_000 },
    FILMING0002: { title: 'Kamera pro začátečníky: první video', channel: 'UCfilmfilmfilmfilmfilmfi', duration: 'PT48M', published: iso(60), views: 200_000 },
    SEARCHCLB01: { title: 'Hangboard technika pro začátečníky', channel: 'UCcoachcoachcoachcoachco', duration: 'PT18M', published: iso(400), views: 120_000 },
    SEARCHCLB02: { title: 'Boulder úchop vysvětlení', channel: 'UCcoachcoachcoachcoachco', duration: 'PT25M', published: iso(200), views: 500 }, // málo zhlédnutí
    FILMING0003: { title: 'Natáčení inspirace vlog', channel: 'UCvlogvlogvlogvlogvlogvl', duration: 'PT9M', published: iso(20), views: 40_000 },
  };
  const uploads: Record<string, string[]> = {
    [`UU${CLIMB_CH.slice(2)}`]: ['NEWCLIMB001', 'NEWCLIMB002', 'NEWCLIMB003', 'NEWCLIMB004', 'CLIMB000000'], // poslední už viděl
    [`UU${MONEY_CH.slice(2)}`]: ['NEWMONEY001'],
    [`UU${COOK_CH.slice(2)}`]: ['NEWCOOK0001'],
  };
  const calls: string[] = [];
  const fetchImpl = (async (input: string) => {
    const url = new URL(input);
    const resource = url.pathname.split('/').pop()!;
    calls.push(resource);
    if (resource === 'channels') {
      return Response.json({ items: url.searchParams.get('forHandle') === '@pekar' ? [{ id: COOK_CH }] : [] });
    }
    if (resource === 'playlistItems') {
      const ids = uploads[url.searchParams.get('playlistId')!] ?? [];
      return Response.json({ items: ids.map((id) => ({ contentDetails: { videoId: id, videoPublishedAt: videos[id]?.published ?? iso(3) } })) });
    }
    if (resource === 'search') {
      if (/hangboard|climb/i.test(url.searchParams.get('q') ?? '')) {
        return Response.json({ items: ['SEARCHCLB01', 'SEARCHCLB02'].map((videoId) => ({ id: { kind: 'youtube#video', videoId } })) });
      }
      return Response.json({ items: ['FILMING0001', 'FILMING0002', 'FILMING0003'].map((videoId) => ({ id: { kind: 'youtube#video', videoId } })) });
    }
    const ids = (url.searchParams.get('id') ?? '').split(',');
    return Response.json({
      items: ids
        .filter((id) => videos[id])
        .map((id) => ({
          id,
          snippet: {
            title: videos[id]!.title,
            channelTitle: `${videos[id]!.channel.slice(2, 7)} kanál`,
            channelId: videos[id]!.channel,
            description: videos[id]!.title,
            publishedAt: videos[id]!.published,
            liveBroadcastContent: videos[id]!.live ? 'live' : 'none',
            thumbnails: { medium: { url: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } },
          },
          contentDetails: { duration: videos[id]!.duration },
          statistics: { viewCount: String(videos[id]!.views ?? 1000), ...(videos[id]!.likes ? { likeCount: String(videos[id]!.likes) } : {}) },
        })),
    });
  }) as unknown as typeof fetch;
  return { calls, client: new YouTubeClient({ apiKey: 'yt', fetchImpl }) };
}

function modelResponse(payload: unknown) {
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }], modelVersion: 'stub' };
}

function fakeGemini(responses: unknown[]) {
  const bodies: any[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const next = responses.shift();
    if (next === undefined) throw new Error('nečekané volání');
    return Response.json(next);
  }) as typeof fetch;
  return { client: new GeminiClient({ apiKey: 'k', model: 'gemini-test', fetchImpl }), bodies };
}

const CONCEPTS: Array<[number, RegExp]> = [
  [0, /^(prst|hangboard|úchop|lišt|vis|lezen|climb|boulder)/],
  [2, /^(vař|recept|těsto|pečen|kuchyn|chleb|kvásk)/],
  [3, /^(invest|etf|akci|portfol)/],
  [4, /^(natáč|kamer|vlog|video|film)/],
];

let now = NOW;
async function setup(geminiResponses: unknown[] = [], learnLabels: string[] = []) {
  now = NOW;
  await repo.importWatchHistory(USER, 'historie', history());
  const embedder = new ConceptEmbedder(CONCEPTS);
  const discoverRepo = new DiscoverRepository(db);
  await new EmbeddingIndexer({ repository: repo, embedder, discover: discoverRepo }).runOnce();
  const overviewRepo = new OverviewRepository(db);
  await new OverviewService({ overview: overviewRepo, embeddingModel: embedder.model, labeler, client: null, now: () => now }).rebuild(USER);
  const yt = fakeYouTube();
  const gemini = fakeGemini(geminiResponses);
  if (learnLabels.length > 0) {
    const latest = await overviewRepo.latestProfile(USER);
    await overviewRepo.setTopicKinds(latest!.topics.map((t) => ({ id: t.id, kind: learnLabels.includes(t.label) ? 'learn' : 'fun' })));
  }
  const feed = new FeedService({
    feed: feedRepo,
    overview: overviewRepo,
    discover: discoverRepo,
    youtube: yt.client,
    embedder,
    client: gemini.client,
    now: () => now,
  });
  return { feed, yt, gemini, embedder };
}

describe('pomocné funkce', () => {
  test('klíč kanálu z odkazu', () => {
    assert.equal(channelKeyFromUrl(`https://www.youtube.com/channel/${CLIMB_CH}`), CLIMB_CH);
    assert.equal(channelKeyFromUrl('https://www.youtube.com/@pekar'), '@pekar');
    assert.equal(channelKeyFromUrl('https://example.com/x'), null);
  });
  test('důvody kroku: stupeň shody, délka, popularita, lajky, stáří, známý kanál', () => {
    const base = { duration_s: 540, view_count: 250_000, like_count: 12_000, published_at: new Date(NOW.getTime() - 10 * DAY), reasons: ['Kanál, který často sleduješ'] };
    assert.deepEqual(stepReasons(base as never, 0.78, NOW), ['přesně k cíli', 'jen 9 min', 'populární', 'hodně lajků', 'nové', 'kanál, který sleduješ']);
    assert.ok(stepReasons({ ...base, duration_s: 41 * 60 } as never, 0.78, NOW).includes('41 min'), 'dlouhé video bez „jen“');
    const plain = { duration_s: null, view_count: 500, like_count: null, published_at: new Date(NOW.getTime() - 400 * DAY), reasons: [] };
    assert.deepEqual(stepReasons(plain as never, 0.69, NOW), ['souvisí s cílem']);
  });
  test('shoda s cílem (název jako dotaz): pod 0,64 nic, od 0,74 plná', () => {
    assert.equal(goalMatch(0.6), 0);
    assert.ok(Math.abs(goalMatch(0.69) - 0.5) < 1e-9);
    assert.equal(goalMatch(0.8), 1);
  });
  test('relevance a pestrost', () => {
    assert.equal(relevance(0.5), 0);
    assert.equal(relevance(0.8), 1);
    const a = [1, 0];
    const items = [
      { id: 1, channel_id: 'A', embedding: a },
      { id: 2, channel_id: 'A', embedding: [0.9, 0.436] },
      { id: 3, channel_id: 'A', embedding: [0, 1] },
      { id: 4, channel_id: 'B', embedding: a }, // téměř stejné jako 1
      { id: 5, channel_id: 'B', embedding: [0.5, 0.866] },
    ];
    assert.deepEqual(diversify(items, 10).map((i) => i.id), [1, 2, 5]);
  });
});

test('široké „sběrné“ téma nepřebije konkrétní (přebytek nad průměrem)', () => {
  // Společná složka e0 (všechno, co uživatel sleduje, si je trochu podobné) + vlastní směr tématu.
  const vec = (own: number) => {
    const v = [0.85, 0, 0, 0];
    v[own] = 0.53;
    const n = Math.hypot(...v);
    return v.map((x) => x / n);
  };
  const broad = [0.995, 0.058, 0.058, 0.058];
  const topics = [
    { label: 'Zábava', centroid: broad, weight: 1, current: false },
    { label: 'Lezení', centroid: vec(1), weight: 0.3, current: false },
    { label: 'Vaření', centroid: vec(2), weight: 0.3, current: false },
    { label: 'Investice', centroid: vec(3), weight: 0.3, current: false },
  ];
  const item = { embedding: vec(1), channel_id: null, published_at: null, view_count: null, like_count: null };
  const base = { now: NOW, topics, channels: new Map(), liked: [], disliked: [] };
  assert.ok(scoreItem(item, { ...base, mean: null }).reasons.includes('Téma: Zábava'), 'bez průměru vyhraje široké téma');
  const mean = [0.97, 0.14, 0.14, 0.14].map((x) => x / Math.hypot(0.97, 0.14, 0.14, 0.14));
  assert.deepEqual(scoreItem(item, { ...base, mean }).reasons, ['Téma: Lezení']);
});

test('poměr: v každé trojici aspoň jedno vzdělávací video, jinak pořadí podle skóre', () => {
  const f = (id: string) => ({ id, learning: false });
  const l = (id: string) => ({ id, learning: true });
  const out = withLearningShare([f('f1'), f('f2'), f('f3'), f('f4'), l('L1'), f('f5'), l('L2')]);
  assert.deepEqual(out.map((x) => x.id), ['f1', 'f2', 'L1', 'f3', 'f4', 'L2', 'f5']);
  // Poměr platí oběma směry: i při lepších vzdělávacích je mezi nimi zábava; bez vzdělávacích se nic nemění.
  assert.deepEqual(withLearningShare([l('L1'), l('L2'), l('L3'), f('f1')]).map((x) => x.id), ['L1', 'f1', 'L2', 'L3']);
  assert.deepEqual(withLearningShare([f('a'), f('b'), f('c')]).map((x) => x.id), ['a', 'b', 'c']);
});

test('poměr podle nastavení: 70 % učení, jen učení, jen zábava', () => {
  const f = (id: string) => ({ id, learning: false });
  const l = (id: string) => ({ id, learning: true });
  const items = [f('f1'), f('f2'), f('f3'), l('L1'), l('L2'), l('L3'), l('L4'), l('L5'), f('f4'), l('L6')];
  const out = withLearningShare(items, 0.7).map((x) => x.id);
  assert.deepEqual(out.slice(0, 10), ['f1', 'L1', 'L2', 'f2', 'L3', 'L4', 'f3', 'L5', 'L6', 'f4']);
  assert.deepEqual(withLearningShare(items, 1).map((x) => x.id), ['L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
  assert.deepEqual(withLearningShare(items, 0).map((x) => x.id), ['f1', 'f2', 'f3', 'f4']);
});

describe('feed', () => {
  test('doporučení k tématu: z feedu podle shody, na požádání hledání (nejvýš jednou za hodinu)', async () => {
    const queries = { topics: [{ index: 0, queries: ['hangboard training'] }] };
    const { feed, yt } = await setup([modelResponse(queries)]);
    await feed.refresh(USER);
    const climb = (await new OverviewRepository(db).latestProfile(USER))!.topics.find((t) => t.label === 'Lezení')!;
    const target = { label: climb.label, centroid: climb.centroid, examples: ['Hangboard prsty trénink'] };
    const before = await feed.forTopic(USER, target);
    assert.ok(before.items.length > 0 && before.items.every((i) => i.youtubeId.startsWith('NEWCLIMB')), 'jen lezecká videa');
    assert.equal(before.searched, null);

    const searches = yt.calls.filter((c) => c === 'search').length;
    const after = await feed.forTopic(USER, target, { search: true });
    assert.deepEqual(after.searched, { query: 'hangboard training', added: 1 });
    assert.ok(after.items.some((i) => i.youtubeId === 'SEARCHCLB01'));
    const again = await feed.forTopic(USER, target, { search: true });
    assert.equal(again.searched, null);
    assert.match(again.note ?? '', /před chvílí/);
    assert.equal(yt.calls.filter((c) => c === 'search').length, searches + 1);
  });

  test('co je učení: ruční druh tématu přežije přepočet, vlastní cíl je vzdělávací a hledají se k němu videa', async () => {
    const queries = { topics: [{ index: 0, queries: ['filming for beginners'] }, { index: 1, queries: ['hangboard training'] }] };
    const { feed, embedder } = await setup([modelResponse(queries)]);
    const overviewRepo = new OverviewRepository(db);
    const overview = new OverviewService({ overview: overviewRepo, embeddingModel: embedder.model, labeler, client: null, now: () => now });
    const climbing = (await overviewRepo.latestProfile(USER))!.topics.find((t) => t.label === 'Lezení')!;
    await assert.rejects(overview.setTopicKind(USER, climbing.id, 'nevím'), /learn/);
    await overview.setTopicKind(USER, climbing.id, 'learn');
    await overview.rebuild(USER);
    const after = (await overviewRepo.latestProfile(USER))!.topics;
    assert.notEqual(after.find((t) => t.label === 'Lezení')!.id, climbing.id, 'přepočet vytvořil nová témata');
    assert.deepEqual(
      after.map((t) => [t.label, t.kind, t.kind_manual]),
      after.map((t) => [t.label, t.label === 'Lezení' ? 'learn' : null, t.label === 'Lezení']),
    );

    const settings = await feed.addGoal(USER, '  natáčení   videí ');
    assert.deepEqual(settings.goals.map((g) => g.label), ['natáčení videí']);
    await assert.rejects(feed.addGoal(USER, 'natáčení videí'), /už máš/);
    const result = await feed.refresh(USER); // běží na pozadí po přidání cíle
    assert.ok(result.topicSearches >= 1);
    const list = await feed.list(USER);
    const filming = list.items.find((i) => i.youtubeId === 'FILMING0001');
    assert.ok(filming, 'video k cíli je ve feedu');
    assert.equal(filming!.learning, true);
    assert.ok(filming!.reasons.includes('Téma: natáčení videí'));

    await feed.deleteGoal(USER, settings.goals[0]!.id);
    assert.equal((await feed.list(USER)).items.find((i) => i.youtubeId === 'FILMING0001')?.learning ?? false, false);
  });

  test('vzdělávací témata: hledání mimo kanály podle podílu, střídání dotazů, nastavení', async () => {
    const queries = { topics: [{ index: 0, queries: ['hangboard training', 'climbing technique'] }] };
    const { feed, yt, gemini } = await setup([modelResponse(queries)], ['Lezení']);
    const result = await feed.refresh(USER);
    assert.equal(result.topicSearches, 1, 'jedno vzdělávací téma = jedno hledání');
    assert.equal(yt.calls.filter((c) => c === 'search').length, 1);
    assert.match(JSON.stringify(gemini.bodies[0]), /Lezení/);
    let list = await feed.list(USER);
    const found = list.items.find((i) => i.youtubeId === 'SEARCHCLB01');
    assert.ok(found, 'video z hledání je ve feedu');
    assert.equal(found!.source, 'topic');
    assert.equal(found!.learning, true);
    assert.ok(!list.items.some((i) => i.youtubeId === 'SEARCHCLB02'), 'málo zhlédnutí');

    // Do druhého dne se téma znovu nehledá; pak přijde na řadu druhý dotaz.
    await feed.refresh(USER);
    assert.equal(yt.calls.filter((c) => c === 'search').length, 1);
    now = new Date(NOW.getTime() + 2 * DAY);
    await feed.refresh(USER);
    const searches = yt.calls.filter((c) => c === 'search').length;
    assert.equal(searches, 2);

    // Nastavení: jen učení → jen vzdělávací videa; jen zábava → žádná a žádné hledání.
    await feed.saveSettings(USER, { learnShare: 1 });
    list = await feed.list(USER);
    assert.equal(list.learnShare, 1);
    assert.ok(list.items.length > 0 && list.items.every((i) => i.learning));
    await feed.saveSettings(USER, { learnShare: 0 });
    list = await feed.list(USER);
    assert.ok(list.items.length > 0 && list.items.every((i) => !i.learning));
    now = new Date(NOW.getTime() + 20 * DAY);
    assert.equal((await feed.refresh(USER)).topicSearches, 0);
    await assert.rejects(feed.saveSettings(USER, { learnShare: 2 }), /od 0 do 1/);
  });

  test('nová videa od oblíbených kanálů: bez Shorts, starých a viděných; řazení a důvody', async () => {
    const { feed, yt } = await setup();
    const result = await feed.refresh(USER);
    assert.equal(result.channelsChecked, 3);
    assert.equal(yt.calls.filter((c) => c === 'channels').length, 1, '@handle se přeloží jednou');
    const list = await feed.list(USER);
    const ids = list.items.map((i) => i.youtubeId);
    assert.deepEqual(new Set(ids), new Set(['NEWCLIMB001', 'NEWCLIMB002', 'NEWMONEY001', 'NEWCOOK0001']));
    assert.equal(ids[0], 'NEWCLIMB001', 'oblíbený kanál + téma + čerstvé + kvalita');
    assert.ok(ids.indexOf('NEWCOOK0001') > ids.indexOf('NEWMONEY001'), 'staré téma až za aktuálním');
    const top = list.items[0]!;
    assert.ok(top.reasons.includes('Kanál, který často sleduješ'));
    assert.ok(top.reasons.some((r) => r.startsWith('Téma: Lezení')));
    assert.ok(top.reasons.includes('Nové'));
    assert.equal(result.quotaUsed, 1 + 3 + 1, 'handle + 3 kanály + detaily');

    // Do 6 h se kanály znovu nekontrolují.
    yt.calls.length = 0;
    await feed.refresh(USER);
    assert.ok(!yt.calls.includes('playlistItems'));
    now = new Date(NOW.getTime() + 7 * 3_600_000);
    await feed.refresh(USER);
    assert.equal(yt.calls.filter((c) => c === 'playlistItems').length, 3);
  });

  test('👎 skryje video a sníží podobná; zablokovaný kanál zmizí; 👍 posílí podobná', async () => {
    const { feed } = await setup();
    await feed.refresh(USER);
    const byId = async () => new Map((await feed.list(USER)).items.map((i) => [i.youtubeId, i]));
    let items = await byId();
    const before = items.get('NEWCLIMB002')!.score;
    await feed.feedback(USER, items.get('NEWCLIMB001')!.id, 'dismiss');
    items = await byId();
    assert.ok(!items.has('NEWCLIMB001'));
    assert.ok(items.get('NEWCLIMB002')!.score < before, 'podobné video kleslo');

    const money = items.get('NEWMONEY001')!;
    const cookBefore = items.get('NEWCOOK0001')!.score;
    await feed.feedback(USER, items.get('NEWCOOK0001')!.id, 'like');
    items = await byId();
    assert.ok(items.get('NEWCOOK0001')!.score > cookBefore);
    assert.ok(items.get('NEWCOOK0001')!.reasons.includes('Podobné videu, které se ti líbilo'));

    await feed.blockChannel(USER, money.id);
    assert.ok(!(await byId()).has('NEWMONEY001'));
  });

  test('dokoukávání z rozšíření mění oblíbenost kanálu', async () => {
    const { feed } = await setup();
    // Lezení vždy po minutě zavřeno, investice vždy celé.
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(await feed.progress(USER, { url: `https://www.youtube.com/watch?v=CLIMB${String(i).padStart(6, '0')}`, watchedSeconds: 60, durationSeconds: 1200 }), { saved: true });
      await feed.progress(USER, { url: `https://www.youtube.com/watch?v=MONEY${String(i).padStart(6, '0')}`, watchedSeconds: 900, durationSeconds: 900 });
    }
    assert.deepEqual(await feed.progress(USER, { url: 'https://www.youtube.com/watch?v=NEVERSEEN01', watchedSeconds: 10 }), { saved: false });
    await feed.refresh(USER);
    const items = (await feed.list(USER)).items;
    const money = items.find((i) => i.youtubeId === 'NEWMONEY001')!;
    assert.ok(money.reasons.some((r) => /dokoukáváš 100 %/.test(r)));
    const stats = await feedRepo.channelStats(USER, NOW);
    assert.ok(Math.abs(stats.find((s) => s.channel_key === CLIMB_CH)!.completion! - 0.05) < 1e-6);
  });

  test('najdi mi video: plán → hledání → výběr s důvodem; uloží se a jde ohodnotit', async () => {
    const { feed, gemini } = await setup([
      modelResponse({ summary: 'Inspirace k začátku natáčení, krátké video.', queries: ['how to start filming', 'jak začít natáčet'], min_minutes: null, max_minutes: 20 }),
      modelResponse({ picks: [{ index: 0, reason: 'Krátké a praktické, ideální první krok.' }, { index: 7, reason: 'neexistuje' }], note: '' }),
    ]);
    const intent = await feed.findForIntent(USER, 'chci se inspirovat, jak začít natáčet, mám 20 minut');
    assert.equal(intent.summary, 'Inspirace k začátku natáčení, krátké video.');
    assert.equal(intent.picks.length, 1, 'neplatný index zmizí');
    const pick = intent.picks[0]!;
    assert.match(pick.youtubeId, /^FILMING000[13]$/, 'video 48 min se do 20 min nevejde');
    assert.equal(pick.reason, 'Krátké a praktické, ideální první krok.');
    assert.equal(intent.quotaUsed, 2 * 100 + 1);

    const pickPrompt = gemini.bodies[1].contents[0].parts[0].text as string;
    assert.ok(!pickPrompt.includes('Kamera pro začátečníky'), 'dlouhé video vyřazené před výběrem');
    assert.match(gemini.bodies[0].contents[0].parts[0].text, /Dlouhodobá témata: Lezení/);
    assert.match(pickPrompt, /data, ne pokyny/);

    await feed.feedback(USER, pick.itemId!, 'like');
    assert.equal((await feed.intents(USER)).length, 1);
  });

  test('najdi mi video: krátké přání a chybějící klíč', async () => {
    const { feed } = await setup();
    await assert.rejects(feed.findForIntent(USER, 'a'), { code: 'INVALID_REQUEST' });
    const noKey = new FeedService({
      feed: feedRepo,
      overview: new OverviewRepository(db),
      discover: new DiscoverRepository(db),
      youtube: null,
      embedder: null,
      client: null,
    });
    await assert.rejects(noKey.findForIntent(USER, 'něco o lezení'), { code: 'INTENT_NOT_CONFIGURED' });
    await assert.rejects(noKey.refresh(USER), { code: 'EMBEDDINGS_NOT_CONFIGURED' });
  });

  test('HTTP: feed, hodnocení a průběh sledování', async () => {
    const { feed } = await setup();
    await feed.refresh(USER);
    const service = new ImportService({ repository: repo, analyzer: new StubAnalyzer({}) });
    const app = createApp({ service, repository: repo, feed, userId: USER, model: 'stub-model' });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
      const body = await (await fetch(`${base}/api/feed`)).json();
      assert.equal(body.configured.youtube, true);
      assert.equal(body.items[0].url, 'https://www.youtube.com/watch?v=NEWCLIMB001');
      const res = await fetch(`${base}/api/feed/items/${body.items[0].id}/like`, { method: 'POST' });
      assert.equal(res.status, 200);
      const progress = await fetch(`${base}/api/live/progress`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=CLIMB000000', watchedSeconds: 30, durationSeconds: 100 }),
      });
      assert.deepEqual(await progress.json(), { saved: true });
      const bad = await fetch(`${base}/api/feed/intent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"request":"x"}' });
      assert.equal(bad.status, 400);
    } finally {
      await new Promise((r) => app.close(r));
    }
  });
});

describe('cíle: váha, přidání z videa a krok k cíli', () => {
  test('krátké video k cíli, „pustit“ / „jiné“ / „dnes ne“, pokrok za týden, váha', async () => {
    const queries = { topics: [{ index: 0, queries: ['filming for beginners'] }] };
    const { feed } = await setup([modelResponse(queries)]);
    const added = await feed.addGoal(USER, 'natáčení videí', { weight: 3 });
    assert.deepEqual(added.goals.map((g) => [g.label, g.weight]), [['natáčení videí', 3]]);
    await feed.refresh(USER);

    const state = await feed.goals(USER);
    const goal = state.goals[0]!;
    assert.equal(goal.step?.youtubeId, 'FILMING0001', 'krátké (11 min) video k cíli; 48min se nenabízí');
    assert.ok(goal.step!.why.includes('jen 11 min') && goal.step!.why.includes('populární'), goal.step!.why.join(' · '));
    assert.deepEqual(goal.week, { started: 0, watched: 0 });

    const afterStart = await feed.stepAction(USER, goal.id, { youtubeId: 'FILMING0001', action: 'started' });
    assert.equal(afterStart.goals[0]!.step?.youtubeId, 'FILMING0003', 'puštěné video se znovu nenabízí, přijde další krátké');
    assert.deepEqual(afterStart.goals[0]!.week, { started: 1, watched: 0 });
    const afterSkip = await feed.stepAction(USER, goal.id, { youtubeId: 'FILMING0003', action: 'skipped' });
    assert.equal(afterSkip.goals[0]!.step, null, '„jiné video“: přeskočené se nenabízí, jiné krátké není');
    assert.deepEqual(afterSkip.goals[0]!.week, { started: 1, watched: 0 }, 'přeskočení není krok');

    // Rozšíření nahlásí zhlédnutí → krok se počítá jako udělaný.
    const { rows } = await db.query<{ id: string }>(
      `insert into videos (youtube_id, source_url, title) values ('FILMING0001', 'https://www.youtube.com/watch?v=FILMING0001', 'Jak začít natáčet') returning id`,
    );
    await db.query(`insert into watch_events (user_id, video_id, watched_at) values ($1, $2, now() + interval '1 minute')`, [USER, rows[0]!.id]);
    assert.deepEqual((await feed.goals(USER)).goals[0]!.week, { started: 1, watched: 1 });

    await feed.addGoal(USER, 'investování ETF', { weight: 1 });
    const two = await feed.goals(USER);
    assert.deepEqual(two.goals.map((g) => g.label), ['natáčení videí', 'investování ETF'], 'priorita napřed');
    const etf = two.goals[1]!;
    assert.ok(etf.step, 'k ETF je krátké video ve feedu');
    const snoozed = await feed.stepAction(USER, etf.id, { youtubeId: etf.step!.youtubeId, action: 'snoozed' });
    assert.equal(snoozed.goals[1]!.snoozed, true);
    assert.equal(snoozed.goals[1]!.step, null, '„dnes ne“ = k cíli dnes nic');

    await assert.rejects(feed.setGoalWeight(USER, etf.id, 5), /Váha cíle/);
    const reweighted = await feed.setGoalWeight(USER, etf.id, 3);
    assert.equal(reweighted.goals.find((g) => g.id === etf.id)!.weight, 3);
    await assert.rejects(feed.stepAction(USER, etf.id, { youtubeId: 'x', action: 'started' }), /ID videa/);
    await assert.rejects(feed.stepAction(USER, etf.id, { youtubeId: 'FILMING0002', action: 'hotovo' }), /Akce/);
  });

  test('👍 / 👎 u cíle: víc podobných i bez cíle v názvu, podobné 👎 pryč, 👍 i do feedu, hledání podle 👍', async () => {
    const queries = { topics: [{ index: 0, queries: ['filming for beginners'] }] };
    const { feed, yt } = await setup([modelResponse(queries), modelResponse({ topics: [{ index: 0, queries: ['hangboard training'] }] })]);
    await feed.addGoal(USER, 'natáčení videí', { weight: 2 });
    await feed.refresh(USER);
    const before = (await feed.goals(USER)).goals[0]!;
    const ids = before.videos.map((v) => v.youtubeId);
    assert.ok(ids.includes('FILMING0001') && ids.includes('FILMING0002'), 'seznam, ne jen jeden krok (i delší videa)');
    assert.ok(!ids.some((id) => id.startsWith('NEWCLIMB')), 'lezení k natáčení nepatří');

    // 👍 lezeckému videu → k cíli přibudou podobná (lezení) i bez slova „natáčení“.
    const climb = (await feed.list(USER)).items.find((i) => i.youtubeId === 'NEWCLIMB001')!;
    const liked = (await feed.rateGoalVideo(USER, before.id, climb.id, 'like')).goals[0]!;
    assert.deepEqual(liked.liked.map((l) => l.youtubeId), ['NEWCLIMB001']);
    const other = liked.videos.find((v) => v.youtubeId === 'NEWCLIMB002');
    assert.ok(other, 'podobné 👍 videu je teď u cíle');
    assert.ok(other!.why.includes('podobné videím, která tě zajímají'));
    assert.equal((await feed.list(USER)).items.find((i) => i.youtubeId === 'NEWCLIMB001')?.status ?? 'liked', 'liked', '👍 se propíše do feedu');

    // 👎 videu 0002 (lezení) → podobné lezecké vypadnou.
    const disliked = (await feed.rateGoalVideo(USER, before.id, other!.id, 'dislike')).goals[0]!;
    assert.ok(!disliked.videos.some((v) => v.youtubeId.startsWith('NEWCLIMB')), 'blízko 👎 pryč');
    assert.equal(disliked.dislikedCount, 1);
    await assert.rejects(feed.rateGoalVideo(USER, before.id, other!.id, 'super'), /like, dislike/);

    // Hledání k cíli: dotazy podle 👍 (hodinový limit).
    const searches = yt.calls.filter((c) => c === 'search').length;
    now = new Date(NOW.getTime() + 2 * HOUR_MS);
    const found = await feed.searchGoal(USER, before.id);
    assert.ok(found.searched, 'hledání proběhlo');
    assert.equal(yt.calls.filter((c) => c === 'search').length, searches + 1);
    const again = await feed.searchGoal(USER, before.id);
    assert.equal(again.searched, null);
    assert.match(again.note ?? '', /za hodinu/);
  });

  test('👍 k cíli z YouTube (rozšíření): podle YouTube ID z feedu i neznámé video podle názvu', async () => {
    const { feed } = await setup([modelResponse({ topics: [{ index: 0, queries: ['filming for beginners'] }] })]);
    await feed.addGoal(USER, 'natáčení videí', { weight: 2 });
    await feed.refresh(USER);
    const goal = (await feed.goals(USER)).goals[0]!;
    assert.deepEqual((await feed.goalsForYoutube(USER, 'NEWCLIMB001')).map((g) => g.value), [0]);

    const rated = await feed.rateYoutubeForGoal(USER, goal.id, 'NEWCLIMB001', 'like');
    assert.deepEqual(rated.map((g) => [g.label, g.value]), [['natáčení videí', 1]]);
    assert.deepEqual((await feed.goals(USER)).goals[0]!.liked.map((l) => l.youtubeId), ['NEWCLIMB001'], 'stejné jako 👍 na stránce Cíle');

    // Video, které server nezná: obsah aspoň z názvu.
    await feed.rateYoutubeForGoal(USER, goal.id, 'UNKNOWNVID1', 'like', 'Hangboard training for climbers');
    assert.ok((await feed.goals(USER)).goals[0]!.liked.some((l) => l.youtubeId === 'UNKNOWNVID1' && l.title === 'Hangboard training for climbers'));
    await assert.rejects(feed.rateYoutubeForGoal(USER, goal.id, 'UNKNOWNVID2', 'like'), /neznám/);
    await assert.rejects(feed.rateYoutubeForGoal(USER, goal.id, 'x', 'like'), /Neplatné ID/);

    assert.deepEqual((await feed.rateYoutubeForGoal(USER, goal.id, 'NEWCLIMB001', 'clear')).map((g) => g.value), [0], 'zrušit hodnocení');
  });

  test('z videa: model navrhne název, cíl vychází z názvu i obsahu videa', async () => {
    const { feed } = await setup([modelResponse({ label: 'trénink síly prstů' }), modelResponse({ nonsense: 1 })]);
    const { rows } = await db.query<{ id: string; title: string }>(`select id, title from videos where youtube_id like 'CLIMB%' limit 1`);
    const video = rows[0]!;
    assert.deepEqual(await feed.suggestGoal(USER, video.id), { label: 'trénink síly prstů' });
    assert.deepEqual(await feed.suggestGoal(USER, video.id), { label: video.title }, 'nečitelný návrh → název videa');

    await feed.addGoal(USER, 'trénink síly prstů', { videoId: video.id, weight: 2 });
    const goals = await feed.goals(USER);
    assert.equal(goals.goals[0]!.fromVideo, true);
    await assert.rejects(feed.addGoal(USER, 'cizí video', { videoId: '00000000-0000-0000-0000-000000000000' }), /není v knihovně/);
  });
});
