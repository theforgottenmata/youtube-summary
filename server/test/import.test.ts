import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { ImportService, ImportError } from '../src/import/import-service.ts';
import { ProviderError } from '../src/gemini/client.ts';
import { searchTerms } from '../src/http/app.ts';
import { deferred, fixture, StubAnalyzer } from './helpers.ts';

const USER = 'local';
const URL_A = 'https://www.youtube.com/watch?v=TESTVIDEO01';
const API = fixture('api-generate-content.synthetic.json');
const BATCH = fixture('batch-job.synthetic.json');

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
  await db.exec('truncate videos, library_items, analysis_runs, segments, segment_corrections cascade');
});

function service(analyzer: StubAnalyzer, now?: () => number) {
  return new ImportService({ repository: repo, analyzer, ...(now ? { now } : {}) });
}

describe('import', () => {
  test('úspěšný import uloží zdroj, segmenty, model, zadání, dobu běhu a spotřebu', async () => {
    let t = 1_000;
    const analyzer = new StubAnalyzer(async () => {
      t += 32_000;
      return API;
    });
    const svc = service(analyzer, () => t);
    const started = await svc.requestImport(USER, 'https://youtu.be/TESTVIDEO01?si=x');
    assert.equal(started.outcome, 'started');
    assert.equal(started.run.status, 'queued');
    await svc.whenIdle();

    assert.deepEqual(analyzer.calls, [URL_A]);
    assert.deepEqual(analyzer.depths, ['full'], 'ručně vložené video = plná analýza obrazu');
    const detail = await svc.getVideoDetail(USER, started.video.id);
    assert.equal(detail.video.youtube_id, 'TESTVIDEO01');
    assert.equal(detail.video.source_url, URL_A);
    assert.equal(detail.video.current_analysis_run_id, started.run.id);

    const run = detail.runs[0]!;
    assert.equal(run.status, 'succeeded');
    assert.equal(run.provider, 'stub');
    assert.equal(run.model, 'stub-model');
    assert.equal(run.model_version, 'gemini-4-hydrogen');
    assert.equal(run.prompt_version, 'test-v1');
    assert.equal(run.response_shape, 'generateContent');
    assert.equal(run.duration_ms, 32_000);
    assert.equal(run.usage_metadata?.totalTokenCount, 95361);
    assert.ok(run.started_at && run.finished_at);

    assert.equal(detail.segments.length, 8);
    assert.deepEqual(
      detail.segments.map((s) => [s.position, s.start_s, s.end_s]),
      [[0, 0, 41], [1, 41, 118], [2, 118, 205], [3, 205, 290], [4, 290, 362], [5, 362, 430], [6, 430, 497], [7, 497, 540]],
    );
    assert.ok(await repo.getRawResponse(run.id), 'surová odpověď je uložená');
  });

  test('úspěšná dávka s prázdnými segmenty skončí jako neúspěšný import', async () => {
    const svc = service(new StubAnalyzer(BATCH));
    const { video, run } = await svc.requestImport(USER, URL_A);
    await svc.whenIdle();

    const detail = await svc.getVideoDetail(USER, video.id);
    const failed = detail.runs.find((r) => r.id === run.id)!;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error_code, 'SEGMENTS_EMPTY');
    assert.equal(failed.provider_state, 'JOB_STATE_SUCCEEDED');
    assert.equal(failed.response_shape, 'batch');
    assert.equal(failed.usage_metadata?.totalTokenCount, 95983);
    assert.deepEqual(failed.validation_issues?.map((i) => i.code), ['SEGMENTS_EMPTY']);
    assert.equal(detail.segments.length, 0);
    assert.equal(detail.video.current_analysis_run_id, null);
  });

  test('nevalidní segmenty se neuloží a důvody jsou u běhu', async () => {
    const bad = { segments: [{ start_s: 10, end_s: 5, topic: 'x', insight: 'y', visual_evidence: 'z' }] };
    const svc = service(new StubAnalyzer({ candidates: [{ content: { parts: [{ text: JSON.stringify(bad) }] }, finishReason: 'STOP' }] }));
    const { video } = await svc.requestImport(USER, URL_A);
    await svc.whenIdle();
    const { runs, segments } = await svc.getVideoDetail(USER, video.id);
    assert.equal(runs[0]!.error_code, 'VALIDATION_FAILED');
    assert.deepEqual(runs[0]!.validation_issues?.map((i) => i.code).sort(), ['START_NOT_BEFORE_END', 'TOO_FEW_SEGMENTS']);
    assert.equal(segments.length, 0);
  });

  test('chyba poskytovatele se uloží s kódem', async () => {
    const svc = service(
      new StubAnalyzer(async () => {
        throw new ProviderError('PROVIDER_FAILED_PRECONDITION', 'FAILED_PRECONDITION: billing', 400);
      }),
    );
    const { video } = await svc.requestImport(USER, URL_A);
    await svc.whenIdle();
    const { runs } = await svc.getVideoDetail(USER, video.id);
    assert.equal(runs[0]!.status, 'failed');
    assert.equal(runs[0]!.error_code, 'PROVIDER_FAILED_PRECONDITION');
  });

  test('stejné video podle YouTube ID se znovu neanalyzuje', async () => {
    const analyzer = new StubAnalyzer(API);
    const svc = service(analyzer);
    const first = await svc.requestImport(USER, URL_A);
    await svc.whenIdle();
    const second = await svc.requestImport(USER, 'https://www.youtube.com/shorts/TESTVIDEO01');
    assert.equal(second.outcome, 'reused');
    assert.equal(second.run.id, first.run.id);
    assert.equal(second.video.id, first.video.id);
    assert.equal(analyzer.calls.length, 1);
  });

  test('souběžné importy stejného videa založí jediný běh', async () => {
    const gate = deferred<unknown>();
    const analyzer = new StubAnalyzer(() => gate.promise);
    const svc = service(analyzer);
    const results = await Promise.all([svc.requestImport(USER, URL_A), svc.requestImport(USER, URL_A)]);
    assert.deepEqual(results.map((r) => r.outcome).sort(), ['in_progress', 'started']);
    assert.equal(results[0]!.run.id, results[1]!.run.id);
    gate.resolve(API);
    await svc.whenIdle();
    assert.equal(analyzer.calls.length, 1);
  });

  test('po chybě jde import zopakovat a aktuální analýza je ta úspěšná', async () => {
    let attempt = 0;
    const svc = service(new StubAnalyzer(async () => (++attempt === 1 ? BATCH : API)));
    const { video } = await svc.requestImport(USER, URL_A);
    await svc.whenIdle();
    const retry = await svc.analyze(USER, video.id);
    assert.equal(retry.outcome, 'started');
    await svc.whenIdle();
    const detail = await svc.getVideoDetail(USER, video.id);
    assert.deepEqual(detail.runs.map((r) => r.status), ['succeeded', 'failed']);
    assert.equal(detail.video.current_analysis_run_id, retry.run.id);
    assert.equal(detail.segments.length, 8);
  });

  test('neplatný odkaz a chybějící analyzátor', async () => {
    await assert.rejects(service(new StubAnalyzer(API)).requestImport(USER, 'https://vimeo.com/1'), (e: unknown) => {
      return e instanceof ImportError && e.code === 'INVALID_URL';
    });
    const noAnalyzer = new ImportService({ repository: repo, analyzer: null });
    await assert.rejects(noAnalyzer.requestImport(USER, URL_A), (e: unknown) => {
      return e instanceof ImportError && e.code === 'ANALYZER_NOT_CONFIGURED' && e.status === 503;
    });
  });

  test('cizí uživatel video nevidí', async () => {
    const svc = service(new StubAnalyzer(API));
    const { video } = await svc.requestImport(USER, URL_A);
    await svc.whenIdle();
    await assert.rejects(svc.getVideoDetail('someone-else', video.id), (e: unknown) => (e as ImportError).status === 404);
    assert.deepEqual(await repo.searchSegments('someone-else', ['hangboard'], 10), []);
  });
});

describe('ruční oprava', () => {
  test('zachová původní hodnoty modelu a odkaz se odvodí z opraveného času', async () => {
    const svc = service(new StubAnalyzer(API));
    const { video } = await svc.requestImport(USER, URL_A);
    await svc.whenIdle();
    const segment = (await svc.getVideoDetail(USER, video.id)).segments[1]!;

    const corrected = await svc.correctSegment(USER, segment.id, { start_s: 47, topic: 'Hangboard – opraveno' });
    assert.equal(corrected.corrected, true);
    assert.equal(corrected.start_s, 47);
    assert.equal(corrected.topic, 'Hangboard – opraveno');
    assert.equal(corrected.model_start_s, 41);
    assert.equal(corrected.model_topic, 'Hangboard základy');
    assert.equal(corrected.end_s, 118);

    const { rows } = await db.query<{ start_s: number; topic: string }>('select start_s, topic from segments where id = $1', [segment.id]);
    assert.deepEqual(rows[0], { start_s: 41, topic: 'Hangboard základy' });

    const reverted = await svc.revertSegment(USER, segment.id);
    assert.equal(reverted.corrected, false);
    assert.equal(reverted.start_s, 41);
  });

  test('odmítne opravu, která by porušila pořadí nebo překryv', async () => {
    const svc = service(new StubAnalyzer(API));
    const { video } = await svc.requestImport(USER, URL_A);
    await svc.whenIdle();
    const segment = (await svc.getVideoDetail(USER, video.id)).segments[1]!;
    const reject = (body: unknown) =>
      assert.rejects(svc.correctSegment(USER, segment.id, body), (e: unknown) => (e as ImportError).code === 'INVALID_CORRECTION');
    await reject({ start_s: 30 });
    await reject({ end_s: 130 });
    await reject({ start_s: 118 });
    await reject({ start_s: -1 });
    await reject({ topic: '' });
    await reject({});
    await reject({ unknown: 1 });
  });
});

describe('vyhledávání', () => {
  test('najde segment bez ohledu na diakritiku a vrátí čas', async () => {
    const svc = service(new StubAnalyzer(API));
    await svc.requestImport(USER, URL_A);
    await svc.whenIdle();

    const byTopic = await repo.searchSegments(USER, searchTerms('hangboard'), 10);
    assert.equal(byTopic[0]?.topic, 'Hangboard základy');
    assert.equal(byTopic[0]?.start_s, 41);

    const noDiacritics = await repo.searchSegments(USER, searchTerms('kratke intervaly tydne'), 10);
    assert.deepEqual(noDiacritics.map((r) => r.topic), ['Frekvence tréninku']);

    const prefix = await repo.searchSegments(USER, searchTerms('regener'), 10);
    assert.ok(prefix.some((r) => r.topic === 'Regenerace'));

    assert.deepEqual(await repo.searchSegments(USER, searchTerms('neexistujícíslovo'), 10), []);
    assert.deepEqual(await repo.searchSegments(USER, searchTerms("'):*|&!"), 10), []);
  });

  test('hledá v opraveném textu', async () => {
    const svc = service(new StubAnalyzer(API));
    const { video } = await svc.requestImport(USER, URL_A);
    await svc.whenIdle();
    const segment = (await svc.getVideoDetail(USER, video.id)).segments[0]!;
    await svc.correctSegment(USER, segment.id, { insight: 'Ručně doplněný pojem campusboard.' });
    const results = await repo.searchSegments(USER, searchTerms('campusboard'), 10);
    assert.equal(results[0]?.segment_id, segment.id);
    assert.equal(results[0]?.corrected, true);
  });
});

describe('trvalé uložení', () => {
  test('data přežijí zavření databáze a přerušené běhy se po startu označí', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pke-'));
    try {
      const first = await openDatabase(dir);
      const firstRepo = new Repository(first);
      const svc = new ImportService({ repository: firstRepo, analyzer: new StubAnalyzer(API) });
      const { video } = await svc.requestImport(USER, URL_A);
      await svc.whenIdle();
      const hanging = await firstRepo.upsertVideo('TESTVIDEO02', 'https://www.youtube.com/watch?v=TESTVIDEO02');
      const { run } = await firstRepo.createRunOrGetActive(hanging.id, 'stub', 'stub-model', 'test-v1');
      await firstRepo.markRunning(run.id);
      await first.close();

      const second = await openDatabase(dir);
      const secondRepo = new Repository(second);
      assert.equal(await secondRepo.failInterruptedRuns(), 1);
      const runs = await secondRepo.listRuns(hanging.id);
      assert.equal(runs[0]!.error_code, 'INTERRUPTED');
      const reopened = new ImportService({ repository: secondRepo, analyzer: null });
      const detail = await reopened.getVideoDetail(USER, video.id);
      assert.equal(detail.segments.length, 8);
      await second.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
