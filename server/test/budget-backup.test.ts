import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { GeminiClient } from '../src/gemini/client.ts';
import { BudgetExceededError, GeminiBudget } from '../src/usage/budget.ts';
import { backupDatabase, BackupScheduler, listBackups, restoreDatabase } from '../src/db/backup.ts';

describe('denní rozpočet na model', () => {
  let db: PGlite;
  before(async () => {
    db = await openDatabase(null);
  });
  after(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.exec('truncate gemini_calls');
  });

  function client(budget: GeminiBudget) {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return Response.json({ candidates: [], usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, totalTokenCount: 150 } });
    }) as unknown as typeof fetch;
    return { calls, gemini: new GeminiClient({ apiKey: 'k', model: 'gemini-test', fetchImpl, budget }) };
  }

  test('po překročení stropu tokenů se další volání odmítne bez dotazu na API', async () => {
    const budget = new GeminiBudget({ db, limits: { dailyTokens: 200, dailyUsd: null }, prices: null });
    const { calls, gemini } = client(budget);
    await gemini.generate({ contents: [] });
    await gemini.generate({ contents: [] });
    assert.equal(calls.length, 2);
    await assert.rejects(gemini.generate({ contents: [] }), (error: unknown) => {
      assert.ok(error instanceof BudgetExceededError);
      assert.equal((error as BudgetExceededError).code, 'PROVIDER_BUDGET_EXCEEDED');
      assert.match((error as Error).message, /300 z 200 tokenů/);
      return true;
    });
    assert.equal(calls.length, 2, 'API se nevolalo');
    const s = await budget.status();
    assert.deepEqual([s.usedTokens, s.calls, s.exceeded], [300, 2, true]);
  });

  test('strop v USD podle ceníku; bez ceníku se ignoruje; bez limitu nic nebrání', async () => {
    const prices = { inputPerM: 1_000, outputPerM: 10_000, audioPerM: 1_000, usdToCzk: null };
    const usd = new GeminiBudget({ db, limits: { dailyTokens: null, dailyUsd: 0.4 }, prices });
    const { gemini } = client(usd);
    await gemini.generate({ contents: [] }); // 0,12 + 0,30 = 0,42 USD
    await assert.rejects(gemini.generate({ contents: [] }), /0\.42 z 0\.4 USD/);

    const noPrices = new GeminiBudget({ db, limits: { dailyTokens: null, dailyUsd: 0.01 }, prices: null });
    assert.equal(noPrices.limits.dailyUsd, null);
    await client(noPrices).gemini.generate({ contents: [] });

    const free = new GeminiBudget({ db, limits: { dailyTokens: null, dailyUsd: null }, prices: null });
    await client(free).gemini.generate({ contents: [] });
  });

  test('počítá se jen dnešek (od místní půlnoci)', async () => {
    await db.query(`insert into gemini_calls (created_at, model, usage) values (now() - interval '2 days', 'm', '{"totalTokenCount": 9999}')`);
    const budget = new GeminiBudget({ db, limits: { dailyTokens: 1000, dailyUsd: null }, prices: null });
    const s = await budget.status();
    assert.equal(s.usedTokens, 0);
    assert.equal(s.exceeded, false);
  });
});

describe('zálohy databáze', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'zalohy-'));
  });

  test('záloha a obnova: data zpět, původní složka se nemaže', async () => {
    const data = join(dir, 'pglite');
    const backups = join(dir, 'backups');
    let db = await openDatabase(data);
    await db.query(`insert into videos (youtube_id, source_url, title) values ('BACKUP00001', 'u', 'Před zálohou')`);
    const info = await backupDatabase(db, backups, { keep: 7 });
    await db.query(`insert into videos (youtube_id, source_url, title) values ('BACKUP00002', 'u', 'Po záloze')`);
    await db.close();

    const restored = await restoreDatabase(info.path, data);
    assert.equal(restored.videos, 1);
    assert.ok(restored.previous && (await readdir(dir)).some((n) => n.startsWith('pglite-pred-obnovou-')));
    db = await openDatabase(data);
    const { rows } = await db.query<{ title: string }>('select title from videos');
    assert.deepEqual(rows.map((r) => r.title), ['Před zálohou']);
    await db.query(`select '[1,2,3]'::vector`); // rozšíření po obnově funguje
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });

  test('drží jen posledních N; plánovač zálohuje jen po uplynutí intervalu', async () => {
    const db = await openDatabase(null);
    for (const minute of [1, 2, 3]) await backupDatabase(db, dir, { keep: 2, now: new Date(2026, 11, 12, 10, minute) });
    assert.deepEqual((await listBackups(dir)).map((b) => b.file), ['zaloha-2026-12-12_1003.tar.gz', 'zaloha-2026-12-12_1002.tar.gz']);

    const logs: string[] = [];
    const scheduler = new BackupScheduler({ db, dir, keep: 5, intervalHours: 24, log: (m) => logs.push(m) });
    assert.equal(await scheduler.runIfDue(), null, 'čerstvá záloha: nic');
    for (const b of await listBackups(dir)) await utimes(b.path, new Date(Date.now() - 2 * 86_400_000), new Date(Date.now() - 2 * 86_400_000));
    assert.ok(await scheduler.runIfDue(), 'stará záloha: nová');
    assert.equal((await listBackups(dir)).length, 3);
    assert.deepEqual(logs, ['Záloha databáze hotová']);
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
});
