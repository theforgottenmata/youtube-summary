import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { ImportService } from '../src/import/import-service.ts';
import { PersonalService } from '../src/personal/personal-service.ts';
import { createApp } from '../src/http/app.ts';

let db: PGlite;
let server: Server;
let base: string;

before(async () => {
  db = await openDatabase(null);
  const repository = new Repository(db);
  const service = new ImportService({ repository, analyzer: null });
  server = createApp({ service, repository, personal: new PersonalService({ db, imports: service }), userId: 'local', model: null, staticDir: null });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  await db.close();
});

async function api(path: string, method = 'GET', body?: unknown) {
  const res = await fetch(base + path, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

test('oblíbené a poznámky: video se přidá do knihovny, filtry, hledání v poznámkách, úpravy', async () => {
  const fav = await api('/api/youtube/FAVORITE001/favorite', 'POST', { favorite: true });
  assert.equal(fav.status, 200);
  assert.equal(fav.body.favorite, true);

  const noted = await api('/api/youtube/NOTEDVIDEO1/notes', 'POST', { text: 'Vyzkoušet hangboard protokol 7/3', startS: 125.7 });
  assert.deepEqual(noted.body.myNotes.map((n: any) => [n.text, n.startS]), [['Vyzkoušet hangboard protokol 7/3', 125]]);
  await api('/api/youtube/NOTEDVIDEO1/notes', 'POST', { text: 'Celkový dojem: dobré' });

  const favorites = await api('/api/library?filter=favorites');
  assert.deepEqual(favorites.body.items.map((i: any) => [i.youtubeId, i.favorite]), [['FAVORITE001', true]]);
  const withNotes = await api('/api/library?filter=notes');
  assert.deepEqual(withNotes.body.items.map((i: any) => [i.youtubeId, i.noteCount]), [['NOTEDVIDEO1', 2]]);
  const searched = await api('/api/library?q=' + encodeURIComponent('hangboard'));
  assert.deepEqual(searched.body.items.map((i: any) => i.youtubeId), ['NOTEDVIDEO1'], 'hledá i v poznámkách');

  const state = await api('/api/youtube/NOTEDVIDEO1');
  assert.equal(state.body.myNotes.length, 2);
  assert.equal(state.body.myNotes[0].startS, 125, 'poznámky s časem první');
  const detail = await api(`/api/videos/${state.body.video.id}`);
  assert.equal(detail.body.myNotes.length, 2);
  assert.equal(detail.body.favorite, false);

  const id = state.body.myNotes[0].id;
  assert.equal((await api(`/api/notes/${id}`, 'PATCH', { text: 'Protokol 7/3 – 6 opakování' })).body.myNotes[0].text, 'Protokol 7/3 – 6 opakování');
  assert.equal((await api(`/api/notes/${id}`, 'DELETE')).body.myNotes.length, 1);
  assert.equal((await api(`/api/notes/${id}`, 'DELETE')).status, 404);

  const unfav = await api('/api/youtube/FAVORITE001/favorite', 'POST', { favorite: false });
  assert.equal(unfav.body.favorite, false);
  assert.equal((await api('/api/library?filter=favorites')).body.items.length, 0);
});

test('chybné vstupy: prázdná poznámka, záporný čas, neplatné ID a hodnota', async () => {
  assert.equal((await api('/api/youtube/NOTEDVIDEO1/notes', 'POST', { text: '   ' })).body.error.code, 'INVALID_NOTE');
  assert.equal((await api('/api/youtube/NOTEDVIDEO1/notes', 'POST', { text: 'x', startS: -3 })).body.error.code, 'INVALID_NOTE');
  assert.equal((await api('/api/youtube/NOTEDVIDEO1/notes', 'POST', { text: 'x'.repeat(4001) })).status, 400);
  assert.equal((await api('/api/youtube/FAVORITE001/favorite', 'POST', { favorite: 'ano' })).body.error.code, 'INVALID_VALUE');
  assert.equal((await api('/api/youtube/kratke/favorite', 'POST', { favorite: true })).status, 404);
});
