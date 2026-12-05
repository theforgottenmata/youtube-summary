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
import { fixture, StubAnalyzer } from './helpers.ts';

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

const report = async (body: unknown, contentType = 'application/json') => {
  const res = await fetch(`${base}/api/live/watch`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

test('živé hlášení: video do knihovny a historie, analýza hned; obnovení stránky nic nezdvojí', async () => {
  const first = await report({
    url: 'https://www.youtube.com/watch?v=LIVEVIDEO01&t=5s',
    title: 'Živé video',
    channelName: 'Kanál',
    channelUrl: 'https://www.youtube.com/@kanal',
    watchedAt: '2026-12-05T11:59:00Z',
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.analysis, 'started');
  assert.equal(first.body.eventCreated, true);
  assert.equal(first.body.video.title, 'Živé video');
  assert.equal(first.body.run.status, 'queued');

  const again = await report({ url: 'https://youtu.be/LIVEVIDEO01' });
  assert.ok(['in_progress', 'reused'].includes(again.body.analysis), 'druhá analýza se nespustí');
  assert.equal(again.body.eventCreated, false);

  await service.whenIdle();
  const done = await report({ url: 'LIVEVIDEO01' });
  assert.equal(done.body.analysis, 'reused');
  assert.equal(done.body.run.status, 'succeeded');
  assert.equal(analyzer.calls.length, 1);
  assert.equal(done.body.autoRunsLast24h, 1);
});

test('denní limit platí i pro živé hlášení; hotová analýza se vrátí i za limitem', async () => {
  assert.equal((await report({ url: 'LIVEVIDEO01' })).body.analysis, 'started');
  assert.equal((await report({ url: 'LIVEVIDEO02' })).body.analysis, 'started');
  const over = await report({ url: 'LIVEVIDEO03' });
  assert.equal(over.body.analysis, 'limit_reached');
  assert.equal(over.body.run, null);
  assert.equal(over.body.video.youtubeId, 'LIVEVIDEO03', 'video se do knihovny uloží i tak');
  await service.whenIdle();
  assert.equal((await report({ url: 'LIVEVIDEO01' })).body.analysis, 'reused');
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
