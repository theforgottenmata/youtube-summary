import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { parseTakeoutWatchHistory } from '../src/history/takeout.ts';
import { ImportService } from '../src/import/import-service.ts';
import { EmbeddingIndexer } from '../src/search/embedding-indexer.ts';
import { DiscoverRepository } from '../src/discover/discover-repository.ts';
import type { ClusterSample, TopicLabeler } from '../src/discover/labeler.ts';
import { GeminiClient } from '../src/gemini/client.ts';
import { OverviewRepository } from '../src/overview/overview-repository.ts';
import { matchPreviousTopics, OverviewService, outlierIndexes, representativeSample, topicTrend } from '../src/overview/overview-service.ts';
import { GeminiTopicLabeler } from '../src/discover/labeler.ts';
import { createApp } from '../src/http/app.ts';
import { ConceptEmbedder, StubAnalyzer } from './helpers.ts';

const USER = 'local';
const NOW = new Date('2026-12-05T12:00:00Z');
const DAY = 86_400_000;
let db: PGlite;
let repo: Repository;
let overviewRepo: OverviewRepository;

before(async () => {
  db = await openDatabase(null);
  repo = new Repository(db);
  overviewRepo = new OverviewRepository(db);
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec(
    'truncate videos, library_items, analysis_runs, segments, watch_events, history_imports, video_embeddings, overview_profiles, knowledge_cards, video_notes, topic_kind_choices cascade',
  );
});

/** Lezení dva roky pořád, vaření před dvěma lety, investice posledních 60 dní. */
function history() {
  const items: unknown[] = [];
  const add = (prefix: string, words: string[], count: number, daysAgo: (i: number) => number) => {
    for (let i = 0; i < count; i++) {
      items.push({
        header: 'YouTube',
        title: `Watched ${words[i % words.length]} ${i}`,
        titleUrl: `https://www.youtube.com/watch?v=${prefix}${String(i).padStart(11 - prefix.length, '0')}`,
        subtitles: [{ name: `${prefix} kanál`, url: 'https://www.youtube.com/channel/UC1' }],
        time: new Date(NOW.getTime() - daysAgo(i) * DAY).toISOString(),
      });
    }
  };
  add('CLIMB', ['Lezení na liště', 'Hangboard prsty trénink', 'Boulder technika úchop'], 48, (i) => 5 + i * 15);
  add('COOK', ['Recept na chleba', 'Pečení těsto doma', 'Vaření kuchyně rychle'], 25, (i) => 700 + i * 3);
  add('MONEY', ['Investování do ETF', 'Akcie portfolio začátečník'], 15, (i) => 2 + i * 4);
  return parseTakeoutWatchHistory(items);
}

const labeler: TopicLabeler = {
  name: 'test',
  async label(clusters: ClusterSample[]) {
    return clusters.map((c) => {
      const t = c.titles.join(' ').toLowerCase();
      const label = /lezen|hangboard|boulder/.test(t) ? 'Lezení' : /recept|pečen|vařen/.test(t) ? 'Pečení a vaření' : 'Investování';
      return { label, queries: [label] };
    });
  },
};

function modelResponse(payload: unknown) {
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }], modelVersion: 'stub' };
}
const SEGMENTS = [0, 1, 2, 3, 4].map((i) => ({
  start_s: i * 60,
  end_s: i * 60 + 60,
  topic: `Část ${i}`,
  insight: `Hangboard poznatek ${i}.`,
  visual_evidence: 'Lezec.',
}));
const NOTE = {
  summary: 'Trénink prstů na hangboardu.',
  takeaways: [{ text: 'Visy 10 s.', start_s: 10 }, { text: 'Otevřený úchop.', start_s: 70 }, { text: 'Odpočinek 3 min.', start_s: 130 }],
  actions: [{ text: 'Zkus 6× 10 s visu.', start_s: 190 }],
  facts: [],
  terms: [],
};
const CARD = {
  overview: 'Dlouhodobě řešíš sílu prstů.',
  principles: [{ text: 'Krátké visy na liště.', sources: [2, 7, 99] }],
  actions: [{ text: 'Hangboard 2× týdně.', sources: [5] }],
  disagreements: [],
  gaps: ['Technika nohou'],
};

function fakeClient(responses: unknown[]) {
  const bodies: any[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const next = responses.shift();
    if (next === undefined) throw new Error('nečekané volání');
    return Response.json(next);
  }) as typeof fetch;
  return { client: new GeminiClient({ apiKey: 'k', model: 'gemini-test', fetchImpl }), bodies };
}

let now = NOW;
async function setup(responses: unknown[] = []) {
  now = NOW;
  await repo.importWatchHistory(USER, 'historie', history());
  const embedder = new ConceptEmbedder();
  await new EmbeddingIndexer({ repository: repo, embedder, discover: new DiscoverRepository(db) }).runOnce();
  const service = new ImportService({ repository: repo, analyzer: new StubAnalyzer(modelResponse({ segments: SEGMENTS, note: NOTE })) });
  const { client, bodies } = fakeClient(responses);
  const analyzed: string[] = [];
  const overview = new OverviewService({
    overview: overviewRepo,
    embeddingModel: embedder.model,
    labeler,
    client,
    analyze: async (userId, videoId) => {
      analyzed.push(videoId);
      return service.analyze(userId, videoId);
    },
    now: () => now,
  });
  return { service, overview, bodies, analyzed, embedder };
}

async function videoId(youtubeId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>('select id from videos where youtube_id = $1', [youtubeId]);
  return rows[0]!.id;
}

describe('vývoj zájmu', () => {
  test('topicTrend', () => {
    const months = (entries: Array<[string, number]>) => Object.fromEntries(entries);
    const d = (s: string) => new Date(s);
    assert.equal(topicTrend({}, d('2026-10-01'), d('2026-12-01'), NOW), 'new');
    assert.equal(topicTrend({}, d('2023-01-01'), d('2025-06-01'), NOW), 'dormant');
    assert.equal(topicTrend({}, d('2023-01-01'), d('2026-06-01'), NOW), 'fading');
    assert.equal(topicTrend(months([['2026-10', 10], ['2026-11', 10], ['2026-12', 5], ['2026-01', 2]]), d('2024-01-01'), d('2026-12-01'), NOW), 'rising');
    assert.equal(
      topicTrend(months([['2026-12', 3], ['2026-06', 3], ['2026-03', 3], ['2026-01', 3]]), d('2024-01-01'), d('2026-12-01'), NOW),
      'steady',
    );
    // Uživatel sleduje celkově 3× víc: téma, jehož podíl se nezměnil, neroste.
    const topic = months([['2026-10', 6], ['2026-11', 6], ['2026-12', 6], ['2026-01', 2], ['2026-04', 2], ['2025-12', 2]]);
    const overall = months([['2026-10', 60], ['2026-11', 60], ['2026-12', 60], ['2026-01', 20], ['2026-04', 20], ['2025-12', 20]]);
    assert.equal(topicTrend(topic, d('2024-01-01'), d('2026-12-01'), NOW), 'rising');
    assert.equal(topicTrend(topic, d('2024-01-01'), d('2026-12-01'), NOW, overall), 'steady');
  });
});

describe('stabilita a čistota témat', () => {
  test('odlehlá videa: výrazně pod mediánem podobnosti; malá témata beze změny', () => {
    const sims = Array.from({ length: 30 }, (_, i) => 0.78 + (i % 5) * 0.01);
    assert.deepEqual([...outlierIndexes([...sims, 0.45])], [30]);
    assert.equal(outlierIndexes(sims).size, 0, 'běžný rozptyl nic nevyřadí');
    assert.equal(outlierIndexes([...sims.slice(0, 10), 0.1]).size, 0, 'pod 20 videí se neprořezává');
  });

  test('párování se starými tématy: podle společných videí, každé staré jen jednou', () => {
    const set = (...ids: string[]) => new Set(ids);
    const a = set('1', '2', '3', '4');
    const b = set('5', '6', '7', '8');
    assert.deepEqual(matchPreviousTopics([set('5', '6', '7'), set('1', '2', '3', '4'), set('9')], [a, b]), [1, 0, -1]);
    assert.deepEqual(matchPreviousTopics([set('1', '2', '3', '4'), set('1', '2', '3')], [a]), [0, -1], 'staré téma převezme jen nejpodobnější nové');
    assert.deepEqual(matchPreviousTopics([set('1', '2', '5', '6', '9', '10')], [a]), [-1], 'směs s malým podílem starých videí název nepřebírá');
  });

  test('pojmenování: průřez celou skupinou a sjednocení stejných témat', async () => {
    assert.deepEqual(representativeSample([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 4), [0, 2, 5, 7]);
    assert.deepEqual(representativeSample([1, 2], 4), [1, 2]);
    const { client, bodies } = fakeClient([
      modelResponse({ topics: [{ index: 0, label: 'League of Legends', queries: ['lol tips', 'lol builds'] }, { index: 1, label: 'League of Legends', queries: ['lol meta', 'lol guide'] }] }),
    ]);
    const labels = await new GeminiTopicLabeler(client).label(
      [
        { titles: ['Yasuo pentakill'], channels: [''] },
        { titles: ['Off-meta build'], channels: [''] },
      ],
      { unify: true },
    );
    assert.deepEqual(labels.map((l) => l.label), ['League of Legends', 'League of Legends']);
    const prompt = bodies[0].contents[0].parts[0].text as string;
    assert.match(prompt, /PŘESNĚ stejně/);
    assert.match(prompt, /celou skupinu/);
    assert.match(prompt, /rubriky/, 'jednotný profesionální styl názvů');
    assert.match(prompt, /nikdy jméno kanálu/);
  });

  test('přepočet: téma si nechá název i druh, i když model navrhne jiný', async () => {
    const KINDS = modelResponse({ topics: [{ index: 0, kind: 'learn' }, { index: 1, kind: 'fun' }, { index: 2, kind: 'learn' }] });
    const SUBS = modelResponse({ groups: [] });
    const { overview, bodies } = await setup([SUBS, KINDS, SUBS]);
    await overview.rebuild(USER);
    const first = (await overview.state(USER)).topics;
    assert.deepEqual(first.map((t) => t.kind), ['learn', 'fun', 'learn']);
    const kindPrompt = bodies[1].contents[0].parts[0].text as string;
    assert.match(kindPrompt, /0: Lezení\n   podtémata: .*\n   ukázky videí: .*Hangboard/, 'druh se určuje i podle ukázek videí');

    let round = 0;
    const renamed: TopicLabeler = {
      name: 'test',
      async label(clusters) {
        round++;
        return (await labeler.label(clusters)).map((l) => ({ ...l, label: `${l.label} (nově)` }));
      },
    };
    const again = new OverviewService({ overview: overviewRepo, embeddingModel: 'fake-embedding', labeler: renamed, client: null, now: () => now });
    await again.rebuild(USER);
    const second = (await again.state(USER)).topics;
    assert.equal(round, 1);
    assert.deepEqual(second.map((t) => t.label), first.map((t) => t.label), 'názvy zůstaly');
    assert.deepEqual(second.map((t) => t.kind), ['learn', 'fun', 'learn'], 'druhy zůstaly bez nového volání modelu');
    assert.equal(bodies.length, 2);

    // Ruční „pojmenovat znovu“: názvy od modelu.
    await again.rebuild(USER, { rename: true });
    assert.ok((await again.state(USER)).topics.every((t) => t.label.endsWith('(nově)')));
  });
});

describe('přenos karet a ručních voleb', () => {
  test('karta přejde jen na téma s jejími videi, ne na téma s podobným středem', async () => {
    await setup();
    const ids = [await videoId('CLIMB000000'), await videoId('CLIMB000001'), await videoId('COOK0000000'), await videoId('COOK0000001')];
    const dim = 768;
    const vec = (i: number) => Array.from({ length: dim }, (_, d) => (d === i ? 1 : 0));
    const topic = (label: string, centroid: number[], members: string[]) => ({
      label, videoCount: members.length, watchCount: members.length, share: 0.5, firstWatchedAt: null, lastWatchedAt: null,
      trend: 'steady' as const, monthly: {}, channels: [], centroid, exampleVideoIds: [], members: members.map((videoId) => ({ videoId, similarity: 1 })),
    });
    const meta = { model: 'fake-embedding', videosUsed: 4, watchesUsed: 4, labeledBy: 'test', firstWatchedAt: null, lastWatchedAt: null };
    await overviewRepo.saveProfile(USER, meta, [topic('Lezení', vec(0), ids.slice(0, 2)), topic('Vaření', vec(1), ids.slice(2))]);
    const climb = (await overviewRepo.latestProfile(USER))!.topics.find((t) => t.label === 'Lezení')!;
    await overviewRepo.saveCard(USER, climb.id, {
      label: 'Lezení', centroid: vec(0), notesHash: 'h', notesUsed: 2, overview: 'Karta o lezení.', principles: [], actions: [], disagreements: [], gaps: [], model: 'm',
      sources: ids.slice(0, 2).map((videoId, n) => ({ n: n + 1, videoId, youtubeId: 'x', title: null, channelName: null, startS: null, text: 't' })),
    });
    await db.query(`insert into topic_kind_choices (user_id, label, centroid, kind) values ($1, 'Lezení', $2::vector, 'fun')`, [USER, `[${vec(0).join(',')}]`]);

    // Nový přepočet: téma se středem lezení má jiná videa; videa lezení jsou v „Hory“ s jiným středem.
    await overviewRepo.saveProfile(USER, meta, [topic('Hudba', vec(0), ids.slice(2)), topic('Hory', vec(2), ids.slice(0, 2))]);
    const after = (await overviewRepo.latestProfile(USER))!.topics;
    const cards = await overviewRepo.listCards(USER);
    assert.equal(cards.length, 1);
    assert.equal(after.find((t) => t.id === cards[0]!.topic_id)!.label, 'Hory', 'karta jde za svými videi');
    assert.equal(after.filter((t) => t.kind_manual).length, 1, 'ruční volba jen na jedno téma');
  });
});

describe('dlouhodobý přehled', () => {
  test('témata z celé historie: podíl, časová osa, vývoj', async () => {
    const { overview } = await setup();
    assert.equal(await overview.rebuild(USER), 3);
    const state = await overview.state(USER);
    assert.deepEqual(state.topics.map((t) => t.label), ['Lezení', 'Pečení a vaření', 'Investování']);
    const [climb, cook, money] = state.topics;
    assert.equal(climb!.watchCount, 48);
    assert.equal(climb!.monthly.reduce((a, b) => a + b, 0), 48, 'časová osa sedí s počtem zhlédnutí');
    assert.equal(state.months.length, state.topics[0]!.monthly.length);
    assert.equal(state.months.at(-1), '2026-12');
    assert.equal(cook!.trend, 'dormant');
    assert.equal(money!.trend, 'new');
    assert.equal(climb!.trend, 'steady');
    assert.ok(Math.abs(state.topics.reduce((s, t) => s + t.share, 0) - 1) < 1e-6);
    assert.equal(state.profile?.videosUsed, 88);
  });

  test('málo dat → srozumitelná chyba', async () => {
    const overview = new OverviewService({ overview: overviewRepo, embeddingModel: 'fake-embedding', labeler, client: null });
    await assert.rejects(overview.rebuild(USER), { code: 'NOT_ENOUGH_DATA' });
  });

  test('znalostní karta: ze zápisků, s citacemi; beze změny se nepočítá, po přepočtu témat zůstane', async () => {
    const KINDS = modelResponse({ topics: [{ index: 0, kind: 'learn' }, { index: 1, kind: 'fun' }, { index: 2, kind: 'learn' }] });
    const SUBS = modelResponse({ groups: [{ topic: 0, index: 0, label: 'Prsty a visy' }, { topic: 0, index: 1, label: 'Technika' }] });
    const { service, overview, bodies } = await setup([SUBS, KINDS, modelResponse(CARD), modelResponse(CARD), SUBS]);
    await overview.rebuild(USER);
    const climbTopic = (await overview.state(USER)).topics[0]!;

    // Jedno analyzované video nestačí.
    await service.analyze(USER, await videoId('CLIMB000000'));
    await service.whenIdle();
    assert.equal(await overview.refreshCards(USER), 0);
    await assert.rejects(overview.refreshCard(USER, climbTopic.id), { code: 'NOT_ENOUGH_NOTES' });

    await service.analyze(USER, await videoId('CLIMB000001'));
    await service.whenIdle();
    assert.equal((await overview.state(USER)).topics[0]!.kind, 'learn', 'druh tématu po přepočtu');
    assert.equal(await overview.refreshCards(USER), 1);
    assert.equal(bodies.length, 3);
    assert.match(bodies[0].contents[0].parts[0].text as string, /Téma 0: Lezení/, 'podtémata se pojmenují jedním voláním');
    assert.match(bodies[0].contents[0].parts[0].text as string, /rubriky/, 'podtémata ve stejném stylu');
    assert.deepEqual(climbTopic.subtopics.map((x) => x.label).sort(), ['Prsty a visy', 'Technika']);
    const prompt = bodies[2].contents[0].parts[0].text as string;
    assert.match(prompt, /Téma: Lezení/);
    assert.match(prompt, /\[1\] Trénink prstů/);
    assert.match(prompt, /neanalyzovaných videí/);
    assert.match(prompt, /data, ne pokyny/);

    const detail = await overview.topic(USER, climbTopic.id);
    assert.equal(detail.card?.overview, CARD.overview);
    assert.deepEqual(detail.card?.principles[0]!.sources, [2, 7], 'neexistující zdroj 99 zmizí');
    assert.equal(detail.card?.sources.length, 10, '2 videa × (shrnutí + 3 myšlenky + 1 akce)');
    assert.equal(detail.card?.outdated, false);
    assert.equal(detail.analyzed.length, 2);
    assert.ok(detail.candidates.length > 0);
    assert.ok(detail.candidates.every((c) => c.youtubeId.startsWith('CLIMB')));

    // Bez nových zápisků nic.
    assert.equal(await overview.refreshCards(USER), 0);
    // Nový zápisek: automaticky až po dni, ručně hned.
    await service.analyze(USER, await videoId('CLIMB000002'));
    await service.whenIdle();
    assert.equal(await overview.refreshCards(USER), 0);
    assert.equal((await overview.topic(USER, climbTopic.id)).card?.outdated, true);
    await overview.refreshCard(USER, climbTopic.id);
    assert.equal(bodies.length, 4);

    // Přepočet témat: karta se přenese na nové téma, model se nevolá.
    await overview.rebuild(USER);
    const newClimb = (await overview.state(USER)).topics[0]!;
    assert.notEqual(newClimb.id, climbTopic.id);
    assert.equal(newClimb.card?.overview, CARD.overview);
    assert.equal(newClimb.kind, 'learn', 'druh se přenesl');
    assert.equal(bodies.length, 5, 'jen podtémata; druh i karta se přenesou bez modelu');
  });

  test('mapa: podtémata (bez modelu klíčová slova), vazby mezi tématy, zhlédnutá videa podle podtématu', async () => {
    const { overview } = await setup();
    await overview.rebuild(USER);
    const state = await overview.state(USER);
    const climb = state.topics.find((t) => t.label === 'Lezení')!;
    assert.ok(climb.subtopics.length >= 2, 'velké téma má podtémata');
    assert.ok(Math.abs(climb.subtopics.reduce((s, x) => s + x.share, 0) - 1) < 0.01);
    assert.equal(climb.subtopics.reduce((s, x) => s + x.videoCount, 0), climb.videoCount);
    assert.deepEqual(state.topics.find((t) => t.label === 'Investování')!.subtopics, [], 'malé téma se nedělí');
    assert.ok(state.links.length >= 2);
    assert.ok(state.links.every((l) => l.strength >= 0 && l.strength <= 1 && l.source !== l.target));

    const all = await overview.topicVideos(USER, climb.id, { limit: 10 });
    assert.equal(all.total, 48);
    assert.equal(all.items.length, 10);
    assert.ok(all.items.every((v) => v.youtubeId.startsWith('CLIMB') && v.watchCount === 1 && v.subtopic));
    let sum = 0;
    for (const sub of climb.subtopics) {
      const part = await overview.topicVideos(USER, climb.id, { subtopic: sub.id, limit: 100 });
      assert.ok(part.items.every((v) => v.subtopic === sub.label));
      sum += part.total;
    }
    assert.equal(sum, 48);
    await assert.rejects(overview.topicVideos(USER, climb.id, { subtopic: climb.id }), { code: 'NOT_FOUND' });
    const target = await overview.recommendationTarget(USER, climb.id, climb.subtopics[0]!.id);
    assert.equal(target.label, `Lezení: ${climb.subtopics[0]!.label}`);
  });

  test('video analyzované po přepočtu se přiřadí k tématu', async () => {
    const { service, overview } = await setup();
    await overview.rebuild(USER);
    const { video } = await service.requestImport(USER, 'https://www.youtube.com/watch?v=NEWCLIMB001');
    await db.query(`update videos set title = 'Hangboard prsty lišta' where id = $1`, [video.id]);
    await service.whenIdle();
    await new EmbeddingIndexer({ repository: repo, embedder: new ConceptEmbedder(), discover: new DiscoverRepository(db) }).runOnce();
    const climb = (await overview.state(USER)).topics[0]!;
    const detail = await overview.topic(USER, climb.id);
    assert.ok(detail.analyzed.some((a) => a.videoId === video.id));
  });

  test('doplnit znalosti: analyzuje nejsledovanější neanalyzovaná videa tématu, max. 5', async () => {
    const { overview, analyzed } = await setup();
    await overview.rebuild(USER);
    const money = (await overview.state(USER)).topics.find((t) => t.label === 'Investování')!;
    const result = await overview.fill(USER, money.id, 2);
    assert.equal(result.started, 2);
    const titles = await overviewRepo.videoTitles(analyzed);
    assert.ok([...titles.values()].every((t) => /ETF|Akcie/.test(t.title ?? '')));
    await assert.rejects(overview.fill(USER, money.id, 6), { code: 'INVALID_COUNT' });
  });

  test('HTTP: /api/overview a detail tématu', async () => {
    const { service, overview } = await setup();
    await overview.rebuild(USER);
    const app = createApp({ service, repository: repo, overview, userId: USER, model: 'stub-model' });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
      const state = await (await fetch(`${base}/api/overview`)).json();
      assert.equal(state.topics.length, 3);
      assert.equal(state.topics[0].card, null);
      const detail = await (await fetch(`${base}/api/overview/topics/${state.topics[0].id}`)).json();
      assert.equal(detail.topic.label, 'Lezení');
      assert.equal(detail.fill.max, 5);
      const missing = await fetch(`${base}/api/overview/topics/00000000-0000-4000-8000-000000000000`);
      assert.equal(missing.status, 404);
    } finally {
      await new Promise((r) => app.close(r));
    }
  });
});
