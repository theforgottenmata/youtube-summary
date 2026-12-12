import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { prices } from '../src/config.ts';
import { usageReport } from '../src/usage/usage-report.ts';
import type { AddressInfo } from 'node:net';
import { Repository } from '../src/db/repository.ts';
import { ImportService } from '../src/import/import-service.ts';
import { createApp } from '../src/http/app.ts';

let db: PGlite;
before(async () => {
  db = await openDatabase(null);
});
after(async () => {
  await db.close();
});

const usage = (prompt: number, output: number, details: Array<[string, number]> = [], thoughts = 0) =>
  JSON.stringify({
    promptTokenCount: prompt,
    candidatesTokenCount: output,
    thoughtsTokenCount: thoughts,
    totalTokenCount: prompt + output + thoughts,
    promptTokensDetails: details.map(([modality, tokenCount]) => ({ modality, tokenCount })),
  });

test('útrata: součty podle druhu a dne, zvuk zvlášť, staré mimo okno; cena jen s ceníkem', async () => {
  await db.query(
    `insert into video_previews (youtube_id, summary, points, terms, model, prompt_version, usage_metadata, created_at)
     values ('PREVIEW0001', 's', '[]', '[]', 'm', 'p', $1, now()),
            ('PREVIEW0002', 's', '[]', '[]', 'm', 'p', $2, now() - interval '1 day'),
            ('PREVIEW0003', 's', '[]', '[]', 'm', 'p', $3, now() - interval '30 days'),
            ('PREVIEW0004', 's', '[]', '[]', 'm', 'p', null, now())`,
    [usage(18_000, 800, [['AUDIO', 16_000], ['VIDEO', 1_500]], 200), usage(10_000, 500), usage(99_999, 1)],
  );

  const tokensOnly = await usageReport(db, { days: 7, prices: null });
  assert.equal(tokensOnly.priced, false);
  assert.equal(tokensOnly.total.calls, 2, 'bez spotřeby a za oknem se nepočítá');
  assert.equal(tokensOnly.total.inputTokens, 28_000);
  assert.equal(tokensOnly.total.audioTokens, 16_000);
  assert.equal(tokensOnly.total.outputTokens, 1_500, 'výstup včetně přemýšlení');
  assert.equal(tokensOnly.total.usd, null);
  assert.deepEqual(tokensOnly.byKind.map((k) => [k.kind, k.label, k.calls]), [['preview', 'Náhled před puštěním', 2]]);
  assert.equal(tokensOnly.byDay.length, 2);
  assert.ok(tokensOnly.byDay[0]!.date > tokensOnly.byDay[1]!.date, 'nejnovější den první');

  const priced = await usageReport(db, { days: 7, prices: { inputPerM: 0.5, audioPerM: 1, outputPerM: 3, usdToCzk: 20 } });
  // 12 000 × 0,5 + 16 000 × 1 + 1 500 × 3 = 26 500 na milion → 0,0265 USD
  assert.ok(Math.abs(priced.total.usd! - 0.0265) < 1e-9);
  assert.ok(Math.abs(priced.total.czk! - 0.53) < 1e-9);
});

test('ceník z prostředí: bez vstupu nebo výstupu nic, zvuk výchozí = vstup, čárka jako desetinná', () => {
  assert.equal(prices({}), null);
  assert.equal(prices({ PRICE_INPUT_USD_PER_M: '0.3' }), null);
  assert.deepEqual(prices({ PRICE_INPUT_USD_PER_M: '0,3', PRICE_OUTPUT_USD_PER_M: '2.5' }), { inputPerM: 0.3, outputPerM: 2.5, audioPerM: 0.3, usdToCzk: null });
  assert.equal(prices({ PRICE_INPUT_USD_PER_M: '1', PRICE_OUTPUT_USD_PER_M: '2', USD_CZK: 'x' })!.usdToCzk, null);
});

test('HTTP: GET /api/usage (dny v mezích), bez databáze 503', async () => {
  const repository = new Repository(db);
  const service = new ImportService({ repository, analyzer: null });
  const withDb = createApp({ service, repository, db, prices: null, userId: 'local', model: null, staticDir: null });
  const withoutDb = createApp({ service, repository, userId: 'local', model: null, staticDir: null });
  for (const s of [withDb, withoutDb]) await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const url = (s: typeof withDb) => `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/usage`;
  try {
    const body = (await (await fetch(`${url(withDb)}?days=999`)).json()) as any;
    assert.equal(body.days, 90);
    assert.ok(Array.isArray(body.byKind) && Array.isArray(body.untracked));
    assert.equal((await fetch(url(withoutDb))).status, 503);
  } finally {
    withDb.close();
    withoutDb.close();
  }
});
