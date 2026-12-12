import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { ImportService } from '../src/import/import-service.ts';
import { createApp } from '../src/http/app.ts';
import { ActivityLog } from '../src/usage/activity.ts';
import { fixture, StubAnalyzer } from './helpers.ts';

let db: PGlite;
let server: Server;
let base: string;
let activity: ActivityLog;

before(async () => {
  db = await openDatabase(null);
  const repository = new Repository(db);
  const service = new ImportService({ repository, analyzer: new StubAnalyzer(fixture('api-generate-content.synthetic.json')) });
  activity = new ActivityLog(db);
  server = createApp({ service, repository, activity, userId: 'local', model: 'stub-model', staticDir: null });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  await db.close();
});

const post = async (path: string, body: unknown) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};

test('záznam používání: stránky, výběr na Dnes, otázky a vyzkoušej v souhrnu', async () => {
  assert.equal((await post('/api/activity', { kind: 'page', page: 'today' })).status, 200);
  await post('/api/activity', { kind: 'page', page: 'today' });
  await post('/api/activity', { kind: 'page', page: 'map' });
  await post('/api/activity', { kind: 'today_pick' });
  // Neznámé události a stránky se neukládají.
  assert.equal((await post('/api/activity', { kind: 'page', page: '/videos/tajne' })).status, 400);
  assert.equal((await post('/api/activity', { kind: 'cokoli' })).status, 400);
  // Události ze serveru (po úspěšné odpovědi na otázku a změně bodu „vyzkoušej“).
  await activity.record('local', 'recall', { knew: true });
  await activity.record('local', 'recall', { knew: false });
  await activity.record('local', 'action', { status: 'done' });
  await activity.record('jiny', 'page', { page: 'today' });
  // Analýza ze stejného období se počítá z tabulky analýz.
  await post('/api/imports', { url: 'https://youtu.be/TESTVIDEO01' });

  const res = await fetch(`${base}/api/activity?days=7`);
  const r = (await res.json()) as any;
  assert.equal(r.activeDays, 1);
  assert.equal(r.totals.pageViews, 3, 'jen události tohoto uživatele');
  assert.equal(r.totals.todayOpens, 2);
  assert.equal(r.totals.todayPicks, 1);
  assert.equal(r.totals.recallKnew, 1);
  assert.equal(r.totals.recallForgot, 1);
  assert.equal(r.totals.actionsDone, 1);
  assert.equal(r.totals.analysesManual, 1);
  assert.deepEqual(r.pages, [{ page: 'today', views: 2 }, { page: 'map', views: 1 }]);
  assert.equal(r.byDay.length, 1);
  assert.equal(r.byDay[0].todayOpens, 2);
});
