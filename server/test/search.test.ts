import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { GeminiEmbedder } from '../src/gemini/embeddings.ts';
import { ImportService } from '../src/import/import-service.ts';
import { EmbeddingIndexer } from '../src/search/embedding-indexer.ts';
import { SearchService } from '../src/search/search-service.ts';
import { classifySegment, summarizeNovelty } from '../src/search/novelty.ts';
import { ConceptEmbedder, fixture, StubAnalyzer } from './helpers.ts';

const USER = 'local';
const DIMS = 768;

class FakeEmbedder extends ConceptEmbedder {}

const CLIMBING = fixture('api-generate-content.synthetic.json');
function response(segments: Array<[number, number, string, string]>) {
  const payload = {
    segments: segments.map(([start_s, end_s, topic, insight]) => ({ start_s, end_s, topic, insight, visual_evidence: 'Mluvčí u stolu.' })),
  };
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }], modelVersion: 'stub' };
}
const CLIMBING_2 = response([
  [0, 60, 'Visy na liště', 'Krátké visy na liště posilují prsty.'],
  [60, 120, 'Úchop', 'Otevřený úchop šetří šlachy prstů.'],
  [120, 180, 'Odpočinek', 'Mezi sériemi dlouhý odpočinek.'],
  [180, 240, 'Hangboard plán', 'Hangboard dvakrát týdně.'],
  [240, 300, 'Shrnutí', 'Prsty rostou pomalu.'],
]);
const COOKING = response([
  [0, 60, 'Těsto', 'Těsto nech kynout hodinu.'],
  [60, 120, 'Pečení', 'Pečení při 220 stupních.'],
  [120, 180, 'Recept', 'Recept na chléb s kváskem.'],
  [180, 240, 'Kuchyně', 'Kuchyně musí být teplá.'],
  [240, 300, 'Vaření', 'Vaření je hlavně trpělivost.'],
]);

let db: PGlite;
let repo: Repository;
let embedder: FakeEmbedder;
let indexer: EmbeddingIndexer;
let service: ImportService;
let search: SearchService;

before(async () => {
  db = await openDatabase(null);
  repo = new Repository(db);
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec('truncate videos, library_items, analysis_runs, segments, segment_corrections, segment_embeddings cascade');
  embedder = new FakeEmbedder();
  indexer = new EmbeddingIndexer({ repository: repo, embedder });
  const analyzer = new StubAnalyzer(async (url: string) =>
    url.includes('CLIMBING002') ? CLIMBING_2 : url.includes('COOKING0001') ? COOKING : CLIMBING,
  );
  service = new ImportService({ repository: repo, analyzer, onSegmentsChanged: () => indexer.schedule() });
  search = new SearchService({ repository: repo, embedder });
});

async function importAll() {
  const ids: Record<string, string> = {};
  for (const id of ['CLIMBING001', 'CLIMBING002', 'COOKING0001']) {
    ids[id] = (await service.requestImport(USER, id)).video.id;
  }
  await service.whenIdle();
  await indexer.whenIdle();
  return ids;
}

describe('hledání podle významu', () => {
  test('po analýze se embeddingy doplní samy; podruhé se nic nepočítá', async () => {
    await importAll();
    assert.deepEqual(await repo.embeddingStats(embedder.model), { embedded: 18, total: 18 });
    const before = embedder.documents;
    assert.equal(await indexer.runOnce(), 0);
    assert.equal(embedder.documents, before);
  });

  test('najde segment podle významu bez společného slova; přesná slova mají přednost', async () => {
    await importAll();
    const meaning = await search.search(USER, 'jak si odpočinout');
    assert.equal(meaning.semantic, true);
    assert.ok(meaning.results.length > 0);
    assert.match(meaning.results[0]!.topic, /Regenerace|Odpočinek/);
    assert.equal(meaning.results[0]!.match, 'meaning');
    assert.ok(!meaning.results.some((r) => r.youtube_id === 'COOKING0001'), 'vaření se k odpočinku nehodí');

    const both = await search.search(USER, 'hangboard');
    assert.equal(both.results[0]!.match, 'both');
  });

  test('oprava segmentu přepočítá jeho embedding', async () => {
    const ids = await importAll();
    const segment = (await service.getVideoDetail(USER, ids['COOKING0001']!)).segments[0]!;
    await service.correctSegment(USER, segment.id, { insight: 'Po pečení spánek a regenerace.' });
    await indexer.whenIdle();
    const results = await search.search(USER, 'zotavení');
    assert.ok(results.results.some((r) => r.segment_id === segment.id));
  });

  test('podobná videa: lezení k lezení, vaření až za ním', async () => {
    const ids = await importAll();
    const similar = await search.similarVideos(USER, ids['CLIMBING001']!);
    assert.equal(similar[0]!.youtube_id, 'CLIMBING002');
    assert.ok(similar[0]!.similarity > (similar.find((s) => s.youtube_id === 'COOKING0001')?.similarity ?? -1));
    assert.ok(!similar.some((s) => s.video_id === ids['CLIMBING001']), 'ne video samo');
  });

  test('novost: porovnává jen s dřív viděnými videi, nejbližší segment s odkazem', async () => {
    const ids = await importAll(); // pořadí v knihovně: CLIMBING001, CLIMBING002, COOKING0001
    const first = await repo.segmentNovelty(USER, ids['CLIMBING001']!, embedder.model);
    assert.ok(first.length > 0);
    assert.ok(first.every((r) => r.similarity === null && r.nearest_video_id === null), 'první video nemá s čím srovnat');

    const second = await repo.segmentNovelty(USER, ids['CLIMBING002']!, embedder.model);
    assert.ok(second.every((r) => r.nearest_video_id === ids['CLIMBING001']), 'jediné dřívější video');
    const fingers = second.find((r) => r.topic === 'Visy na liště')!;

    const cooking = await repo.segmentNovelty(USER, ids['COOKING0001']!, embedder.model);
    const dough = cooking.find((r) => r.topic === 'Těsto')!;
    assert.ok(fingers.similarity! > dough.similarity!, 'lezení k lezení je bližší než těsto k čemukoli');
  });

  test('klasifikace segmentu: bez historie nové, hranice prahů', () => {
    assert.equal(classifySegment(null), 'new');
    assert.equal(classifySegment(0.73), 'new');
    assert.equal(classifySegment(0.74), 'related');
    assert.equal(classifySegment(0.81), 'related');
    assert.equal(classifySegment(0.86), 'known');
    assert.equal(classifySegment(0.95), 'known');
  });

  test('souhrn novosti: související napůl, prázdné video nic nového', () => {
    assert.deepEqual(summarizeNovelty(['new', 'new', 'related', 'known']), {
      share: 0.625,
      level: 'some',
      counts: { new: 2, related: 1, known: 1 },
    });
    assert.equal(summarizeNovelty(['known', 'known', 'related']).level, 'low');
    assert.equal(summarizeNovelty([]).share, 0);
  });

  test('bez embedderu nebo při jeho chybě zůstává fulltext', async () => {
    await importAll();
    const plain = new SearchService({ repository: repo, embedder: null });
    const res = await plain.search(USER, 'hangboard');
    assert.equal(res.semantic, false);
    assert.ok(res.results.every((r) => r.match === 'text'));

    const broken = new SearchService({
      repository: repo,
      embedder: { model: 'x', dimensions: DIMS, embedDocuments: async () => [], embedQuery: async () => { throw new Error('down'); } },
    });
    assert.ok((await broken.search(USER, 'hangboard')).results.length > 0);
  });
});

describe('Gemini embedder', () => {
  test('tvar požadavku, klíč v hlavičce, zkrácení a normalizace', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, headers: init.headers as Record<string, string>, body });
      const vec = (n: number) => ({ values: Array.from({ length: 1000 }, (_, i) => (i === n ? 3 : 0) + (i === 999 ? 4 : 0)) });
      if (url.endsWith(':batchEmbedContents')) return Response.json({ embeddings: body.requests.map((_: unknown, i: number) => vec(i)) });
      return Response.json({ embedding: vec(5) });
    }) as typeof fetch;
    const e = new GeminiEmbedder({ apiKey: 'tajny-klic', model: 'gemini-embedding-001', dimensions: 768, fetchImpl });
    const [doc] = await e.embedDocuments(['a']);
    const query = await e.embedQuery('b');
    assert.equal(calls[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents');
    assert.equal(calls[0]!.headers['x-goog-api-key'], 'tajny-klic');
    assert.ok(!calls[0]!.url.includes('tajny-klic'));
    assert.deepEqual(calls[0]!.body.requests[0], {
      model: 'models/gemini-embedding-001',
      content: { parts: [{ text: 'a' }] },
      taskType: 'RETRIEVAL_DOCUMENT',
      outputDimensionality: 768,
    });
    assert.equal(calls[1]!.body.taskType, 'RETRIEVAL_QUERY');
    assert.equal(doc!.length, 768);
    assert.equal(doc![0], 1, 'po zkrácení na 768 zůstane jen 3 → normalizace 1');
    assert.equal(query[5], 1);
  });

  test('chyba poskytovatele se přenese s kódem', async () => {
    const fetchImpl = (async () => Response.json({ error: { status: 'NOT_FOUND', message: 'model not found' } }, { status: 404 })) as typeof fetch;
    const e = new GeminiEmbedder({ apiKey: 'k', model: 'neexistuje', fetchImpl });
    await assert.rejects(e.embedQuery('x'), { code: 'NOT_FOUND' });
  });
});

test('indexer: při limitu API (429) počká a pokračuje', async () => {
  const { EmbeddingError } = await import('../src/gemini/embeddings.ts');
  const inner = new ConceptEmbedder();
  let calls = 0;
  const flaky = {
    model: inner.model,
    dimensions: inner.dimensions,
    embedQuery: (t: string) => inner.embedQuery(t),
    embedDocuments: async (texts: string[]) => {
      calls++;
      if (calls === 1) throw new EmbeddingError('RESOURCE_EXHAUSTED', 'limit', 429);
      return inner.embedDocuments(texts);
    },
  };
  await service.requestImport(USER, 'CLIMBING001');
  await service.whenIdle();
  await indexer.whenIdle();
  await db.exec('truncate segment_embeddings');
  const retrying = new EmbeddingIndexer({ repository: repo, embedder: flaky, retryDelayMs: 1 });
  assert.equal(await retrying.runOnce(), 8);
  assert.equal(calls, 2);
});
