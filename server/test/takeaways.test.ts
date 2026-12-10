import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { GeminiClient } from '../src/gemini/client.ts';
import { parseTakeaways, TakeawayService } from '../src/takeaways/takeaway-service.ts';
import { parseSpeech, SPEECH_FPS } from '../src/takeaways/speech.ts';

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
  await db.exec('truncate videos, library_items, watch_events, video_details, video_takeaways, overview_profiles cascade');
});

/** Zhlédnuté video s popisem z YouTube. */
async function watched(youtubeId: string, title: string, description: string | null, opts: { category?: string; product?: string; details?: boolean; durationS?: number } = {}) {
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
    await db.query(`insert into video_details (video_id, available, category_id, description, duration_s) values ($1, true, $2, $3, $4)`, [
      id, opts.category ?? '17', description, opts.durationS ?? 600,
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

/** Přehled s jedním tématem učení a jedním zábavy; videa se přiřadí podle `kinds`. */
async function topics(kinds: Record<string, 'learn' | 'fun'>) {
  const { rows } = await db.query<{ id: string }>(
    `insert into overview_profiles (user_id, model, videos_used, watches_used, labeled_by) values ($1, 'm', 1, 1, 'test') returning id`,
    [USER],
  );
  const zero = `[${new Array(768).fill(0).join(',')}]`;
  const ids: Record<string, string> = {};
  for (const kind of ['learn', 'fun'] as const) {
    const t = await db.query<{ id: string }>(
      `insert into overview_topics (profile_id, position, label, video_count, watch_count, share, trend, monthly, channels, centroid, example_video_ids, kind)
       values ($1, 0, $2, 1, 1, 0.5, 'steady', '{}', '[]', $3, '[]', $2) returning id`,
      [rows[0]!.id, kind, zero],
    );
    ids[kind] = t.rows[0]!.id;
  }
  for (const [videoId, kind] of Object.entries(kinds)) {
    await db.query(`insert into overview_topic_videos (topic_id, video_id, similarity) values ($1, $2, 0.9)`, [ids[kind], videoId]);
  }
}

describe('přínos z řeči', () => {
  test('parseSpeech: prázdná věta = nic, časy za koncem videa pryč, max. 3 myšlenky', () => {
    const out = parseSpeech({ takeaway: '  Škorpion ztlumí švih zpevněním lopatek. ', points: [
      { text: 'Lopatky dolů', start_s: 60 }, { text: 'Čas za koncem', start_s: 9999 }, { text: 'Třetí bod', start_s: 1 }, { text: 'Čtvrtý bod' },
    ] }, 600)!;
    assert.equal(out.text, 'Škorpion ztlumí švih zpevněním lopatek.');
    assert.deepEqual(out.points.map((p) => p.start_s), [60, null, 1]);
    assert.deepEqual(parseSpeech({ takeaway: '', points: [] }, 600), { text: null, points: [] });
    assert.equal(parseSpeech({ x: 1 }, 600), null);
  });

  test('jen učení, prázdný popis, neanalyzované, 3–45 min; řeč skoro bez obrazu; denní strop', async () => {
    const learnEmpty = await watched('LEARNEMPTY1', 'Why Don\'t More Climbers Use This', 'Get my course: ');
    const learnEmpty2 = await watched('LEARNEMPTY2', 'These 3 Things', 'Links:');
    const learnLong = await watched('LEARNLONG01', 'Dlouhý podcast', 'Patreon:', { durationS: 3 * 3600 });
    const learnShort = await watched('LEARNSHORT1', 'Krátké', 'Merch:', { durationS: 60 });
    const funEmpty = await watched('FUNEMPTY001', 'League clip', 'Twitch:');
    const learnGood = await watched('LEARNGOOD01', 'Hangboard', 'Trénink prstů: 7 s visy, 3 min pauza.');
    await topics({ [learnEmpty]: 'learn', [learnEmpty2]: 'learn', [learnLong]: 'learn', [learnShort]: 'learn', [funEmpty]: 'fun', [learnGood]: 'learn' });

    // Popis: všechna videa v jedné dávce (podle názvu); jen Hangboard má větu.
    const descriptions = modelResponse({ items: [{ index: 2, takeaway: 'Na hangboardu stačí 7 s visy se 3 min pauzou.' }] });
    const speech = modelResponse({ takeaway: 'Škorpion ztlumí švih zpevněním lopatek.', points: [{ text: 'Lopatky dolů', start_s: 60 }] });
    const { client, bodies } = fakeClient([descriptions, speech]);
    const service = new TakeawayService({ db, client, speechDailyLimit: 1, speechMaxMinutes: 45 });
    await service.fill(USER, 1);
    assert.equal(await service.pending(USER, 1), 1, 'z řeči čekají 2 videa, strop je 1');
    assert.equal(await service.fillSpeech(USER, 1), 1);
    assert.equal(await service.fillSpeech(USER, 1), 0, 'strop 1 za 24 h');

    assert.equal(bodies.length, 2);
    const parts = bodies[1].contents[0].parts;
    assert.deepEqual(parts[0].videoMetadata, { fps: SPEECH_FPS });
    assert.equal(bodies[1].generationConfig.mediaResolution, 'MEDIA_RESOLUTION_LOW');
    assert.match(parts[0].fileData.fileUri, /LEARNEMPTY[12]/, 'jen učení s prázdným popisem v limitu délky');

    const { rows } = await repo.recentWatches(USER, 24);
    const spoken = rows.find((r) => r.takeaway_source === 'speech')!;
    assert.equal(spoken.takeaway, 'Škorpion ztlumí švih zpevněním lopatek.');
    assert.deepEqual(spoken.takeaway_points, [{ text: 'Lopatky dolů', start_s: 60 }]);

    // Popis se znovu nepočítá přes shrnutí z řeči (jiná verze zadání).
    assert.equal(await service.fill(USER, 1), 0);
  });

  test('video, které model nezpracuje (400), se uloží bez věty; výpadek (503) se zkusí příště', async () => {
    const id = await watched('LEARNEMPTY1', 'Lezení', 'Links:');
    await topics({ [id]: 'learn' });
    await db.query(`insert into video_takeaways (video_id, text, input_hash, model, prompt_version) values ($1, null, 'h', 'm', 'takeaway-description-v2')`, [id]);

    const down = new GeminiClient({ apiKey: 'k', model: 'g', fetchImpl: (async () => new Response('{}', { status: 503 })) as typeof fetch });
    await assert.rejects(new TakeawayService({ db, client: down, speechDailyLimit: 5 }).fillSpeech(USER, 1));
    const still = await db.query<{ source: string }>(`select source from video_takeaways where video_id = $1`, [id]);
    assert.equal(still.rows[0]!.source, 'description', 'po výpadku se nic neuloží');

    const refused = new GeminiClient({
      apiKey: 'k', model: 'g',
      fetchImpl: (async () => Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Video nelze zpracovat' } }, { status: 400 })) as typeof fetch,
    });
    assert.equal(await new TakeawayService({ db, client: refused, speechDailyLimit: 5 }).fillSpeech(USER, 1), 1);
    const saved = await db.query<{ source: string; text: string | null }>(`select source, text from video_takeaways where video_id = $1`, [id]);
    assert.deepEqual(saved.rows[0], { source: 'speech', text: null });
  });

  test('vypnuto (strop 0) nic nevolá', async () => {
    const id = await watched('LEARNEMPTY1', 'Lezení', 'Links:');
    await topics({ [id]: 'learn' });
    const service = new TakeawayService({ db, client: fakeClient([]).client, speechDailyLimit: 0 });
    assert.equal(await service.fillSpeech(USER, 1), 0);
  });
});
