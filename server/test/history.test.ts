import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { parseTakeoutWatchHistory } from '../src/history/takeout.ts';
import { ImportService } from '../src/import/import-service.ts';
import { fixture, StubAnalyzer } from './helpers.ts';

const USER = 'local';
let db: PGlite;
let repo: Repository;

before(async () => {
  db = await openDatabase(null);
  repo = new Repository(db);
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec('truncate videos, library_items, analysis_runs, segments, segment_corrections, watch_events, history_imports cascade');
});

const takeout = () => parseTakeoutWatchHistory(fixture('takeout-watch-history.synthetic.json'));
const all = { filter: 'all' as const, q: '', limit: 50, offset: 0 };

describe('import historie', () => {
  test('uloží videa bez analýzy, knihovnu a zhlédnutí; opakovaný import nic nezdvojí', async () => {
    const first = await repo.importWatchHistory(USER, 'historie sledování.json', takeout());
    assert.equal(first.entries_total, 8);
    assert.equal(first.events_created, 4);
    assert.equal(first.events_duplicate, 0);
    assert.equal(first.videos_new, 3);
    assert.deepEqual([first.skipped_removed, first.skipped_ads, first.skipped_invalid], [1, 1, 2]);

    const second = await repo.importWatchHistory(USER, 'historie sledování.json', takeout());
    assert.equal(second.events_created, 0);
    assert.equal(second.events_duplicate, 4);
    assert.equal(second.videos_new, 0);

    const { rows, total } = await repo.listLibrary(USER, all);
    assert.equal(total, 3);
    const video = rows.find((r) => r.youtube_id === 'TESTVIDEO01')!;
    assert.equal(video.title, 'Syntetické video o lezení');
    assert.equal(video.channel_name, 'Syntetický kanál');
    assert.equal(video.channel_url, 'https://www.youtube.com/channel/UCsynthetic1');
    assert.equal(video.watch_count, 2);
    assert.equal(video.last_watched_at?.toISOString(), '2026-11-30T19:05:12.345Z');
    assert.equal(video.added_at.toISOString(), '2026-11-02T08:00:00.000Z');
    assert.equal(video.latest_status, null, 'z historie se nic neanalyzuje');
    assert.equal(rows[0]!.youtube_id, 'TESTVIDEO01', 'řazeno podle posledního zhlédnutí');

    const summary = await repo.librarySummary(USER);
    assert.equal(summary.videos, 3);
    assert.equal(summary.analyzed, 0);
    assert.equal(summary.watch_events, 4);
  });

  test('nepřepíše název a autora, které už video má', async () => {
    const existing = await repo.upsertVideo('TESTVIDEO01', 'https://www.youtube.com/watch?v=TESTVIDEO01');
    await repo.updateVideoMetadata(existing.id, { title: 'Název z oEmbed', channelName: 'Kanál z oEmbed', thumbnailUrl: null });
    await repo.importWatchHistory(USER, null, takeout());
    const video = await repo.findVideoByYoutubeId('TESTVIDEO01');
    assert.equal(video?.title, 'Název z oEmbed');
    assert.equal(video?.channel_name, 'Kanál z oEmbed');
  });

  test('historie je osobní', async () => {
    await repo.importWatchHistory(USER, null, takeout());
    assert.equal((await repo.listLibrary('someone-else', all)).total, 0);
    assert.equal((await repo.librarySummary('someone-else')).watch_events, 0);
  });

  test('video z historie jde analyzovat a filtry knihovny odpovídají stavu', async () => {
    await repo.importWatchHistory(USER, null, takeout());
    const svc = new ImportService({ repository: repo, analyzer: new StubAnalyzer(fixture('api-generate-content.synthetic.json')) });
    const video = (await repo.findVideoByYoutubeId('TESTVIDEO01'))!;
    const result = await svc.analyze(USER, video.id);
    assert.equal(result.outcome, 'started');
    await svc.whenIdle();
    assert.equal((await svc.analyze(USER, video.id)).outcome, 'reused');

    const ids = async (filter: 'analyzed' | 'not_analyzed' | 'failed') =>
      (await repo.listLibrary(USER, { ...all, filter })).rows.map((r) => r.youtube_id).sort();
    assert.deepEqual(await ids('analyzed'), ['TESTVIDEO01']);
    assert.deepEqual(await ids('not_analyzed'), ['TESTMUSIC01', 'TESTPRIV001']);
    assert.deepEqual(await ids('failed'), []);

    const detail = await svc.getVideoDetail(USER, video.id);
    assert.deepEqual(
      detail.watches.map((w) => w.watched_at.toISOString()),
      ['2026-11-30T19:05:12.345Z', '2026-11-02T08:00:00.000Z'],
    );
  });

  test('hledání v knihovně podle názvu bez diakritiky a stránkování', async () => {
    await repo.importWatchHistory(USER, null, takeout());
    const found = await repo.listLibrary(USER, { ...all, q: 'lezeni' });
    assert.deepEqual(found.rows.map((r) => r.youtube_id), ['TESTVIDEO01']);
    assert.equal((await repo.listLibrary(USER, { ...all, q: '100%_' })).total, 0);
    const page = await repo.listLibrary(USER, { ...all, limit: 2, offset: 2 });
    assert.equal(page.total, 3);
    assert.equal(page.rows.length, 1);
  });

  test('velký export (20 000 záznamů) se uloží v rozumném čase', async () => {
    const entries = Array.from({ length: 20_000 }, (_, i) => ({
      header: 'YouTube',
      title: `Watched Video ${i}`,
      titleUrl: `https://www.youtube.com/watch?v=${String(i % 5000).padStart(11, 'X')}`,
      subtitles: [{ name: `Kanál ${i % 300}` }],
      time: new Date(Date.UTC(2020, 0, 1) + i * 3_600_000).toISOString(),
    }));
    const started = Date.now();
    const result = await repo.importWatchHistory(USER, null, parseTakeoutWatchHistory(entries));
    const elapsed = Date.now() - started;
    assert.equal(result.events_created, 20_000);
    assert.equal(result.videos_new, 5000);
    assert.ok(elapsed < 30_000, `import trval ${elapsed} ms`);
    const listStarted = Date.now();
    const page = await repo.listLibrary(USER, all);
    assert.equal(page.total, 5000);
    assert.ok(Date.now() - listStarted < 5000, `výpis knihovny trval ${Date.now() - listStarted} ms`);
    console.log(`import 20k: ${elapsed} ms, výpis: ${Date.now() - listStarted} ms`);
  });
});
