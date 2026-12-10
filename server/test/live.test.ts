import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { ImportService } from '../src/import/import-service.ts';
import { LiveWatchService } from '../src/live/live-watch.ts';
import { createApp } from '../src/http/app.ts';
import { parseTakeoutWatchHistory } from '../src/history/takeout.ts';
import { AutoAnalysisPolicy } from '../src/live/auto-policy.ts';
import type { OverviewRepository } from '../src/overview/overview-repository.ts';
import { ConceptEmbedder, fixture, StubAnalyzer } from './helpers.ts';

let db: PGlite;
let repo: Repository;
let server: Server;
let service: ImportService;
let analyzer: StubAnalyzer;
let base: string;
const clock = { now: new Date('2026-12-05T12:00:00Z') };

before(async () => {
  db = await openDatabase(null);
  repo = new Repository(db);
  analyzer = new StubAnalyzer(fixture('api-generate-content.synthetic.json'));
  service = new ImportService({ repository: repo, analyzer });
  const live = new LiveWatchService({ repository: repo, service, dailyLimit: 2, now: () => clock.now });
  server = createApp({ service, repository: repo, live, userId: 'local', model: 'stub-model', staticDir: null });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  await db.close();
});
beforeEach(async () => {
  await service.whenIdle();
  await db.exec('truncate videos, library_items, analysis_runs, segments, segment_corrections, watch_events, history_imports cascade');
  analyzer.calls = [];
});

const progress = async (body: unknown) => {
  const res = await fetch(`${base}/api/live/progress`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
/** Hlášení + průběh: 10 minut z 20minutového videa. */
const watch = async (url: string) => {
  await report({ url });
  return progress({ url, watchedSeconds: 600, durationSeconds: 1200 });
};

const report = async (body: unknown, contentType = 'application/json') => {
  const res = await fetch(`${base}/api/live/watch`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

test('živé hlášení: video do knihovny a historie; analýza až po zhlédnutí poloviny; nic se nezdvojí', async () => {
  const first = await report({
    url: 'https://www.youtube.com/watch?v=LIVEVIDEO01&t=5s',
    title: 'Živé video',
    channelName: 'Kanál',
    channelUrl: 'https://www.youtube.com/@kanal',
    watchedAt: '2026-12-05T11:59:00Z',
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.analysis, 'waiting', 'na začátku sledování se nic neplatí');
  assert.equal(first.body.eventCreated, true);
  assert.equal(first.body.video.title, 'Živé video');
  assert.equal(first.body.run, null);
  assert.equal(analyzer.calls.length, 0);

  const early = await progress({ url: 'LIVEVIDEO01', watchedSeconds: 300, durationSeconds: 1200 });
  assert.equal(early.body.analysis, 'waiting');
  assert.equal(early.body.reason, 'not_watched_enough');

  const half = await progress({ url: 'LIVEVIDEO01', watchedSeconds: 600, durationSeconds: 1200 });
  assert.equal(half.body.analysis, 'started');
  assert.equal(half.body.run.status, 'queued');

  const again = await progress({ url: 'LIVEVIDEO01', watchedSeconds: 660, durationSeconds: 1200 });
  assert.ok(['in_progress', 'reused'].includes(again.body.analysis), 'druhá analýza se nespustí');

  await service.whenIdle();
  const done = await report({ url: 'LIVEVIDEO01' });
  assert.equal(done.body.analysis, 'reused');
  assert.equal(done.body.run.status, 'succeeded');
  assert.equal(analyzer.calls.length, 1);
  assert.deepEqual(analyzer.depths, ['economy'], 'automatická analýza šetří obraz');
  assert.equal(done.body.autoRunsLast24h, 1);
});

test('krátká a příliš dlouhá videa se automaticky neanalyzují', async () => {
  await report({ url: 'LIVEVIDEO01' });
  const short = await progress({ url: 'LIVEVIDEO01', watchedSeconds: 100, durationSeconds: 100 });
  assert.deepEqual([short.body.analysis, short.body.reason], ['skipped', 'too_short']);
  await report({ url: 'LIVEVIDEO02' });
  const long = await progress({ url: 'LIVEVIDEO02', watchedSeconds: 1800, durationSeconds: 3 * 3600 });
  assert.deepEqual([long.body.analysis, long.body.reason], ['skipped', 'too_long']);
  assert.equal(analyzer.calls.length, 0);
});

test('denní limit platí i pro živé hlášení; hotová analýza se vrátí i za limitem', async () => {
  assert.equal((await watch('LIVEVIDEO01')).body.analysis, 'started');
  assert.equal((await watch('LIVEVIDEO02')).body.analysis, 'started');
  const over = await watch('LIVEVIDEO03');
  assert.equal(over.body.analysis, 'limit_reached');
  assert.equal(over.body.run, null);
  await service.whenIdle();
  assert.equal((await report({ url: 'LIVEVIDEO01' })).body.analysis, 'reused');
});

test('zábavné téma se automaticky neanalyzuje, téma učení ano', async () => {
  const embedder = new ConceptEmbedder();
  const topics = [
    { label: 'Lezení', kind: 'learn', centroid: embedder.vector('lezení hangboard') },
    { label: 'Humor', kind: 'fun', centroid: embedder.vector('vtipné pranky') },
  ];
  const overview = { latestProfile: async () => ({ profile: {}, topics }) } as unknown as OverviewRepository;
  const policy = new AutoAnalysisPolicy({ overview, embedder });
  const live = new LiveWatchService({ repository: repo, service, dailyLimit: 5, policy, now: () => clock.now });
  const video = await repo.recordLiveWatch('local', 'LIVEVIDEO05', 'https://www.youtube.com/watch?v=LIVEVIDEO05', {
    title: 'Vtipné pranky', channelName: null, channelUrl: null, watchedAt: clock.now,
  });
  const fun = await live.progress('local', { url: 'LIVEVIDEO05', watchedSeconds: 900, durationSeconds: 1200 });
  assert.deepEqual([fun!.analysis, fun!.reason, fun!.topic], ['skipped', 'not_learning', 'Humor']);
  await repo.recordLiveWatch('local', 'LIVEVIDEO06', 'https://www.youtube.com/watch?v=LIVEVIDEO06', {
    title: 'Hangboard trénink lezení', channelName: null, channelUrl: null, watchedAt: clock.now,
  });
  const learn = await live.progress('local', { url: 'LIVEVIDEO06', watchedSeconds: 900, durationSeconds: 1200 });
  assert.equal(learn!.analysis, 'started');
  assert.equal(learn!.topic, 'Lezení');
  assert.ok(video);
});

test('pozdější import historie stejné zhlédnutí nezdvojí', async () => {
  await report({ url: 'LIVEVIDEO01', watchedAt: '2026-12-05T11:59:00Z' });
  const parsed = parseTakeoutWatchHistory([
    { header: 'YouTube', title: 'Watched x', titleUrl: 'https://www.youtube.com/watch?v=LIVEVIDEO01', time: '2026-12-05T11:58:30Z' },
    { header: 'YouTube', title: 'Watched x', titleUrl: 'https://www.youtube.com/watch?v=LIVEVIDEO01', time: '2026-12-01T10:00:00Z' },
  ]);
  const imported = await repo.importWatchHistory('local', 'export', parsed, 'portability');
  assert.equal(imported.events_created, 1, 'jen starší zhlédnutí je nové');
  assert.equal(imported.events_duplicate, 1);
});

test('neplatné hlášení a jiný typ obsahu se odmítnou', async () => {
  assert.equal((await report({ url: 'https://example.com/watch?v=LIVEVIDEO01' })).status, 400);
  assert.equal((await report({ nic: true })).status, 400);
  assert.equal((await report('url=LIVEVIDEO01', 'text/plain')).status, 415, 'cizí web nepošle „simple request“');
});
