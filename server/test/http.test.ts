import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { ImportService } from '../src/import/import-service.ts';
import { createApp } from '../src/http/app.ts';
import { fixture, StubAnalyzer } from './helpers.ts';

let db: PGlite;
let server: Server;
let service: ImportService;
let base: string;

before(async () => {
  db = await openDatabase(null);
  const repository = new Repository(db);
  service = new ImportService({ repository, analyzer: new StubAnalyzer(fixture('api-generate-content.synthetic.json')) });
  server = createApp({ service, repository, userId: 'local', model: 'stub-model', staticDir: null });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  await db.close();
});

async function api(path: string, init?: RequestInit) {
  const res = await fetch(base + path, init);
  return { status: res.status, body: (await res.json()) as any };
}
const post = (path: string, body: unknown) =>
  api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('průchod: import → stav → detail → hledání → odkaz na zdroj', async () => {
  const created = await post('/api/imports', { url: 'https://youtu.be/TESTVIDEO01' });
  assert.equal(created.status, 202);
  assert.equal(created.body.outcome, 'started');
  await service.whenIdle();

  const library = await api('/api/library');
  assert.equal(library.body.items.length, 1);
  assert.equal(library.body.items[0].status, 'succeeded');
  assert.equal(library.body.items[0].segmentCount, 8);

  const detail = await api(`/api/videos/${created.body.video.id}`);
  assert.equal(detail.body.segments.length, 8);
  assert.equal(detail.body.segments[2].url, 'https://www.youtube.com/watch?v=TESTVIDEO01&t=118s');
  assert.equal(detail.body.runs[0].usage.videoTokens, 88172);
  assert.equal(detail.body.runs[0].raw_response, undefined, 'surová odpověď se v detailu neposílá');

  const search = await api('/api/search?q=' + encodeURIComponent('krátké intervaly'));
  assert.equal(search.body.results[0].url, 'https://www.youtube.com/watch?v=TESTVIDEO01&t=118s');

  const again = await post('/api/imports', { url: 'TESTVIDEO01' });
  assert.equal(again.status, 200);
  assert.equal(again.body.outcome, 'reused');

  const segmentId = detail.body.segments[2].id;
  const corrected = await api(`/api/segments/${segmentId}/correction`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ start_s: 120 }),
  });
  assert.equal(corrected.status, 200);
  assert.equal(corrected.body.segment.url, 'https://www.youtube.com/watch?v=TESTVIDEO01&t=120s');
  assert.equal(corrected.body.segment.original.startS, 118);
});

test('chybové odpovědi', async () => {
  assert.equal((await post('/api/imports', { url: 'https://example.com' })).body.error.code, 'INVALID_URL');
  assert.equal((await post('/api/imports', {})).status, 400);
  assert.equal((await api('/api/imports', { method: 'POST', body: 'x' })).status, 415);
  assert.equal((await api('/api/videos/00000000-0000-0000-0000-000000000000')).status, 404);
  assert.equal((await api('/api/nope')).status, 404);
});

test('nahrání historie z Takeout a analýza videa z knihovny', async () => {
  const body = JSON.stringify(fixture('takeout-watch-history.synthetic.json'));
  const uploaded = await api('/api/history-imports', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-file-name': encodeURIComponent('historie sledování.json') },
    body,
  });
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.body.import.fileName, 'historie sledování.json');
  assert.equal(uploaded.body.import.eventsCreated, 4);

  const html = await api('/api/history-imports', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '<html><body>Jiná stránka</body></html>',
  });
  assert.equal(html.status, 422);
  assert.equal(html.body.error.code, 'NOT_A_HISTORY');

  const notAnalyzed = await api('/api/library?filter=not_analyzed');
  const music = notAnalyzed.body.items.find((i: any) => i.youtubeId === 'TESTMUSIC01');
  assert.equal(music.status, null);
  assert.equal(music.watchCount, 1);
  assert.ok(notAnalyzed.body.summary.watchEvents >= 4);

  const analyzed = await post(`/api/videos/${music.id}/analyze`, {});
  assert.equal(analyzed.status, 202);
  await service.whenIdle();
  const detail = await api(`/api/videos/${music.id}`);
  assert.equal(detail.body.runs[0].status, 'succeeded');
  assert.equal(detail.body.watches.length, 1);

  const imports = await api('/api/history-imports');
  assert.equal(imports.body.items.length, 1);
});

test('připojení Google bez konfigurace: stav říká „nenastaveno“, connect vrací 503', async () => {
  const status = await api('/api/google/status');
  assert.deepEqual(status.body, { configured: false, connected: false });
  const connect = await api('/api/google/connect');
  assert.equal(connect.status, 503);
  assert.equal(connect.body.error.code, 'GOOGLE_NOT_CONFIGURED');
});

test('večerní výběr: videa zhlédnutá za posledních 24 h, nejnovější první, stav analýzy', async () => {
  const created = await post('/api/imports', { url: 'https://youtu.be/TODAYVIDEO1' });
  await service.whenIdle();
  const other = await post('/api/imports', { url: 'https://youtu.be/TODAYVIDEO2' });
  await service.whenIdle();
  await db.query(`update analysis_runs set status = 'failed' where video_id = $1`, [other.body.video.id]);
  await db.query(`update videos set current_analysis_run_id = null where id = $1`, [other.body.video.id]);
  await db.query(
    `insert into watch_events (user_id, video_id, watched_at, product) values
       ('local', $1, now() - interval '2 hours', 'YouTube'),
       ('local', $1, now() - interval '30 hours', 'YouTube'),
       ('local', $2, now() - interval '1 hour', 'YouTube'),
       ('local', $2, now() - interval '50 minutes', 'YouTube Music')`,
    [created.body.video.id, other.body.video.id],
  );

  const today = await api('/api/today');
  assert.equal(today.status, 200);
  assert.deepEqual(today.body.items.map((i: any) => i.youtubeId), ['TODAYVIDEO1'], 'video puštěné i v YouTube Music je hudba');
  assert.equal(today.body.musicSkipped, 1);
  const [first] = today.body.items;
  assert.equal(first.analyzed, true);
  assert.equal(first.watchCount, 1, 'zhlédnutí před 30 h je mimo okno');
  assert.equal(first.topic, null, 'bez Přehledu není téma');
  assert.equal(first.novelty, null, 'bez embedderu novost není');

  await db.query(`delete from watch_events where video_id = $1 and product = 'YouTube Music'`, [other.body.video.id]);
  const after = await api('/api/today');
  assert.deepEqual(after.body.items.map((i: any) => i.youtubeId), ['TODAYVIDEO2', 'TODAYVIDEO1'], 'nejnovější první');
  assert.equal(after.body.items[0].analyzed, false);
  assert.equal(after.body.items[0].lastRunStatus, 'failed');

  const week = await api('/api/today?hours=48');
  assert.equal(week.body.items.find((i: any) => i.youtubeId === 'TODAYVIDEO1').watchCount, 2);
});

test('večerní výběr bez hudby: kategorie Music, koncerty a covery podle názvu, YouTube Music', async () => {
  const ids: Record<string, string> = {};
  for (const id of ['MUSICCLIP01', 'CONCERTO201', 'CLIMBFEET01', 'MUSICAPP001']) {
    ids[id] = (await post('/api/imports', { url: `https://youtu.be/${id}` })).body.video.id;
  }
  await service.whenIdle();
  const titles: Record<string, string> = {
    MUSICCLIP01: 'Viktor Sheen – Syndrom',
    CONCERTO201: 'BUKA - Gambit | Praha O2 Arena 5.12.2026',
    CLIMBFEET01: 'Soloing a 50 ft wall – feature test',
    MUSICAPP001: 'Podcast o tréninku',
  };
  for (const [yt, title] of Object.entries(titles)) await db.query(`update videos set title = $2 where id = $1`, [ids[yt], title]);
  await db.query(`insert into video_details (video_id, available, category_id) values ($1, true, '10')`, [ids['MUSICCLIP01']]);
  await db.query(
    `insert into watch_events (user_id, video_id, watched_at, product) values
       ('local', $1, now() - interval '5 minutes', 'YouTube'),
       ('local', $2, now() - interval '6 minutes', 'YouTube'),
       ('local', $3, now() - interval '7 minutes', 'YouTube'),
       ('local', $4, now() - interval '8 minutes', 'YouTube Music')`,
    [ids['MUSICCLIP01'], ids['CONCERTO201'], ids['CLIMBFEET01'], ids['MUSICAPP001']],
  );

  const today = await api('/api/today');
  const shown = today.body.items.map((i: any) => i.youtubeId);
  assert.ok(shown.includes('CLIMBFEET01'), '„50 ft“ ani „feature“ nejsou hudba');
  for (const yt of ['MUSICCLIP01', 'CONCERTO201', 'MUSICAPP001']) assert.ok(!shown.includes(yt), `${yt} je hudba`);
  assert.equal(today.body.musicSkipped, 3);
});

test('stav videa podle YouTube ID (boční panel rozšíření)', async () => {
  const unknown = await api('/api/youtube/NEZNAMEVID1');
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.video, null, 'video mimo knihovnu = nic');
  assert.equal((await api('/api/youtube/kratke')).status, 404);

  const created = await post('/api/imports', { url: 'https://youtu.be/PANELVIDEO1' });
  await service.whenIdle();
  await db.query(
    `insert into video_takeaways (video_id, text, source, input_hash, model, prompt_version, points)
     values ($1, 'Krátké intervaly zvednou kondici.', 'speech', 'h', 'm', 'p', '[{"text":"Interval 30 s","start_s":42}]')`,
    [created.body.video.id],
  );
  const state = await api('/api/youtube/PANELVIDEO1');
  assert.equal(state.body.video.id, created.body.video.id);
  assert.equal(state.body.run.status, 'succeeded');
  assert.equal(state.body.takeaway.text, 'Krátké intervaly zvednou kondici.');
  assert.deepEqual(state.body.takeaway.points, [{ text: 'Interval 30 s', startS: 42 }]);
  assert.equal(state.body.novelty, null, 'bez embedderu novost není');
  assert.equal(state.body.segments.length, 8, 'části z analýzy pro „Už zaznělo“');
  assert.equal(typeof state.body.segments[0].insight, 'string');
});
