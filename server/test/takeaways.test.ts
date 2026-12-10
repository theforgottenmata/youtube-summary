import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { GeminiClient } from '../src/gemini/client.ts';
import { parseTakeaways, TakeawayService } from '../src/takeaways/takeaway-service.ts';

const USER = 'local';

function modelResponse(payload: unknown) {
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }], modelVersion: 'stub' };
}
function fakeClient(responses: unknown[]) {
  const bodies: any[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const next = responses.shift();
    if (next === undefined) throw new Error('nečekané volání');
    return Response.json(next);
  }) as typeof fetch;
  return { client: new GeminiClient({ apiKey: 'k', model: 'gemini-test', fetchImpl }), bodies };
}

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
  await db.exec('truncate videos, library_items, watch_events, video_details, video_takeaways cascade');
});

/** Zhlédnuté video s popisem z YouTube. */
async function watched(youtubeId: string, title: string, description: string | null, opts: { category?: string; product?: string; details?: boolean } = {}) {
  const { rows } = await db.query<{ id: string }>(
    `insert into videos (youtube_id, source_url, title) values ($1, $2, $3) returning id`,
    [youtubeId, `https://www.youtube.com/watch?v=${youtubeId}`, title],
  );
  const id = rows[0]!.id;
  await db.query(`insert into library_items (user_id, video_id) values ($1, $2)`, [USER, id]);
  await db.query(`insert into watch_events (user_id, video_id, watched_at, product) values ($1, $2, now() - interval '1 hour', $3)`, [
    USER, id, opts.product ?? 'YouTube',
  ]);
  if (opts.details !== false) {
    await db.query(`insert into video_details (video_id, available, category_id, description) values ($1, true, $2, $3)`, [
      id, opts.category ?? '17', description,
    ]);
  }
  return id;
}

describe('přínos z popisu', () => {
  test('parseTakeaways: index → věta, prázdné a krátké = nic, cizí indexy pryč', () => {
    assert.deepEqual(
      parseTakeaways({ items: [{ index: 2, takeaway: '  Janja přelezla  9b+ jako první žena. ' }, { index: 1, takeaway: '' }, { index: 7, takeaway: 'x'.repeat(30) }] }, 3),
      [null, 'Janja přelezla 9b+ jako první žena.', null],
    );
    assert.equal(parseTakeaways({ nonsense: 1 }, 2), null);
  });

  test('jedno volání na dávku; hudba, YouTube Music a videa bez popisu se neposílají; podruhé nic', async () => {
    const climb = await watched('CLIMBVIDEO1', 'Janja Garnbret VS Bibliographie 9b+', 'On June 6th Janja became the first woman to climb Bibliographie 9b+. https://x.y');
    const promo = await watched('PROMOVIDEO1', 'Vánoční trhy', 'Herohero: Reddit:');
    await watched('MUSICVIDEO1', 'Viktor Sheen – Syndrom', 'Official video', { category: '10' });
    await watched('MUSICAPP001', 'Podcast', 'Rozhovor', { product: 'YouTube Music' });
    await watched('NODETAILS01', 'Bez detailů', null, { details: false });

    const { client, bodies } = fakeClient([
      modelResponse({ items: [{ index: 1, takeaway: 'Janja Garnbret jako první žena přelezla Bibliographie 9b+.' }, { index: 2, takeaway: '' }] }),
    ]);
    let prepared = 0;
    const service = new TakeawayService({ db, client, prepare: async () => prepared++ });
    assert.equal(await service.pending(USER, 1), 2);
    assert.equal(await service.fill(USER, 1), 2);
    assert.equal(prepared, 1, 'před generováním se doplní popisy');
    assert.equal(bodies.length, 1);
    const prompt = bodies[0].contents[0].parts[0].text as string;
    assert.ok(!prompt.includes('Syndrom') && !prompt.includes('Podcast') && !prompt.includes('Bez detailů'));
    assert.ok(!prompt.includes('https://'), 'odkazy z popisu se vyčistí');
    assert.equal(await service.fill(USER, 1), 0, 'podruhé se nic nevolá');

    const { rows } = await repo.recentWatches(USER, 24);
    const byId = new Map(rows.map((r) => [r.video_id, r]));
    assert.equal(byId.get(climb)!.takeaway, 'Janja Garnbret jako první žena přelezla Bibliographie 9b+.');
    assert.equal(byId.get(promo)!.takeaway, null);
    assert.equal(byId.get(promo)!.takeaway_done, true, 'popis nic neříká ≠ zatím nevzniklo');
  });

  test('změna popisu → nová věta; nečitelný výstup se uloží bez vět a neopakuje se', async () => {
    const id = await watched('CLIMBVIDEO1', 'Lezení', 'Trénink prstů na hangboardu, 3 série po 10 s.');
    const bad = fakeClient([modelResponse({ nonsense: true })]);
    const service = new TakeawayService({ db, client: bad.client });
    assert.equal(await service.fill(USER, 1), 1);
    assert.equal(await service.fill(USER, 1), 0, 'nečitelná dávka se neplatí znovu');

    await db.query(`update video_details set description = 'Nový popis: 4 série po 7 s na 20mm liště.' where video_id = $1`, [id]);
    const good = fakeClient([modelResponse({ items: [{ index: 1, takeaway: 'Na 20mm liště stačí 4 série po 7 s.' }] })]);
    assert.equal(await new TakeawayService({ db, client: good.client }).fill(USER, 1), 1);
    const { rows } = await db.query<{ text: string }>(`select text from video_takeaways where video_id = $1`, [id]);
    assert.equal(rows[0]!.text, 'Na 20mm liště stačí 4 série po 7 s.');
  });

  test('bez modelu nic nečeká ani nevolá', async () => {
    await watched('CLIMBVIDEO1', 'Lezení', 'Trénink prstů.');
    const service = new TakeawayService({ db, client: null });
    assert.equal(await service.pending(USER, 1), 0);
    assert.equal(await service.fill(USER, 1), 0);
  });
});
