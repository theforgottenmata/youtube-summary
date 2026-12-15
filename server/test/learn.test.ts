import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { GeminiClient } from '../src/gemini/client.ts';
import { ImportService } from '../src/import/import-service.ts';
import { LearnRepository } from '../src/learn/learn-repository.ts';
import { LearnService } from '../src/learn/learn-service.ts';
import { BOX_INTERVAL_DAYS, scheduleReview } from '../src/learn/recall.ts';
import { createApp } from '../src/http/app.ts';
import { StubAnalyzer } from './helpers.ts';

const USER = 'local';
const DAY = 24 * 3600 * 1000;

function modelResponse(payload: unknown) {
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }], modelVersion: 'stub' };
}
const SEGMENTS = [0, 1, 2, 3, 4].map((i) => ({
  start_s: i * 60, end_s: i * 60 + 60, topic: `Část ${i}`, insight: `Poznatek ${i} o tréninku prstů.`, visual_evidence: 'Lezec.',
}));
const NOTE = {
  summary: 'Jak bezpečně trénovat prsty na hangboardu.',
  takeaways: [{ text: 'Krátké visy 10 s na 20mm liště.', start_s: 5 }],
  actions: [
    { text: 'Zkus 6× 10 s visu se 3 min pauzou, 2× týdně.', start_s: 190 },
    { text: 'Natoč se při ustřelení nohou.', start_s: 250 },
  ],
  facts: [{ text: 'Šlachy se adaptují pomaleji než svaly.', start_s: 120 }],
  terms: [{ term: 'Hangboard', explanation: 'Deska s lištami na trénink prstů.' }],
};

/** GeminiClient s podvrženým fetch: odpovědi z fronty, požadavky se ukládají. */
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
let learnRepo: LearnRepository;
let service: ImportService;
let now: Date;

before(async () => {
  db = await openDatabase(null);
  repo = new Repository(db);
  learnRepo = new LearnRepository(db);
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec('truncate videos, library_items, analysis_runs, segments, video_notes, recall_question_sets, action_items cascade');
  service = new ImportService({ repository: repo, analyzer: new StubAnalyzer(modelResponse({ segments: SEGMENTS, note: NOTE })) });
  now = new Date();
});

async function importVideo(id = 'LEARNVIDEO1', user = USER) {
  const { video } = await service.requestImport(user, id);
  await service.whenIdle();
  return video.id;
}
function learnService(client: GeminiClient | null) {
  return new LearnService({ learn: learnRepo, client, now: () => now });
}
const QUESTIONS = {
  questions: [
    { question: 'Jak dlouhé visy doporučuje video na 20mm liště?', answer: 'Krátké, 10 s.', start_s: 5 },
    { question: 'Proč trénovat prsty opatrně?', answer: 'Šlachy se adaptují pomaleji než svaly.', start_s: 99999 },
  ],
};

describe('plánování opakování', () => {
  test('správně = další přihrádka a delší pauza; chybně = zpět na začátek; po poslední vyřazeno', () => {
    const t = new Date('2026-12-10T08:00:00Z');
    assert.deepEqual(scheduleReview(0, true, t), { box: 1, dueAt: new Date(t.getTime() + BOX_INTERVAL_DAYS[1] * DAY), retired: false });
    assert.deepEqual(scheduleReview(3, false, t), { box: 0, dueAt: new Date(t.getTime() + DAY), retired: false });
    assert.equal(scheduleReview(BOX_INTERVAL_DAYS.length - 1, true, t).retired, true);
  });
});

describe('otázky ze zápisku', () => {
  test('model sestaví otázky jednou; čas mimo video se zahodí; zápisky se znovu nepočítají', async () => {
    await importVideo();
    const { client, bodies } = fakeClient([modelResponse(QUESTIONS)]);
    const learn = learnService(client);
    assert.equal(await learn.generateMissing(), 1);
    assert.equal(await learn.generateMissing(), 0, 'druhý běh nic nevolá');
    assert.equal(bodies.length, 1);
    assert.match(bodies[0].contents[0].parts[0].text, /Šlachy se adaptují/);
    const { rows } = await db.query<any>('select question, start_s from recall_questions order by position');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].start_s, 5);
    assert.equal(rows[1].start_s, null, 'čas za koncem videa se zahodí');
  });

  test('bez modelu nebo při nečitelném výstupu záloha z pojmů; prázdný výsledek (hudba) se nezopakuje', async () => {
    await importVideo('LEARNVIDEO1');
    await learnService(null).generateMissing();
    const { rows } = await db.query<any>(`select s.source, q.question from recall_question_sets s join recall_questions q using (note_id)`);
    assert.deepEqual(rows, [{ source: 'terms', question: 'Co znamená „Hangboard“?' }]);

    await importVideo('LEARNVIDEO2');
    const bad = fakeClient([modelResponse({ nonsense: true })]);
    await learnService(bad.client).generateMissing();
    await importVideo('LEARNVIDEO3');
    const music = fakeClient([modelResponse({ questions: [] })]);
    assert.equal(await learnService(music.client).generateMissing(), 1);
    assert.equal(await learnService(music.client).generateMissing(), 0, 'video bez otázek se znovu neposílá');
    const sets = await db.query<any>(`select source, (select count(*)::int from recall_questions q where q.note_id = s.note_id) as n from recall_question_sets s order by created_at`);
    assert.deepEqual(sets.rows.map((r: any) => [r.source, r.n]), [['terms', 1], ['terms', 1], ['model', 0]]);
  });
});

describe('opakování na dnešek', () => {
  test('otázky se ukážou až druhý den, odpověď je posune; cizí uživatel je nevidí', async () => {
    await importVideo();
    const learn = learnService(fakeClient([modelResponse(QUESTIONS)]).client);
    await learn.generateMissing();

    assert.equal((await learn.today(USER)).recall.cards.length, 0, 'hned po analýze ne');
    now = new Date(Date.now() + 13 * 3600 * 1000);
    const today = await learn.today(USER);
    assert.equal(today.recall.cards.length, 2);
    assert.equal(today.recall.cards[0]!.url, 'https://www.youtube.com/watch?v=LEARNVIDEO1&t=5s');

    const r = await learn.review(USER, today.recall.cards[0]!.id, true);
    assert.equal(r.box, 1);
    await learn.review(USER, today.recall.cards[1]!.id, false);
    const after = await learn.today(USER);
    assert.equal(after.recall.cards.length, 0, 'obě naplánované dopředu');
    assert.equal(after.recall.reviewedThisSession, 2);

    assert.equal((await learn.today('jiny')).recall.cards.length, 0);
    await assert.rejects(learn.review('jiny', today.recall.cards[0]!.id, true), /neexistuje/);
    await assert.rejects(learn.review(USER, today.recall.cards[0]!.id, 'ano'), /true, nebo false/);
  });

  test('nejvýš 5 otázek za posezení', async () => {
    for (const id of ['LEARNVIDEO1', 'LEARNVIDEO2', 'LEARNVIDEO3']) await importVideo(id);
    const learn = learnService(fakeClient([modelResponse(QUESTIONS), modelResponse(QUESTIONS), modelResponse(QUESTIONS)]).client);
    await learn.generateMissing();
    now = new Date(Date.now() + 13 * 3600 * 1000);
    const today = await learn.today(USER);
    assert.equal(today.recall.due, 6);
    assert.equal(today.recall.cards.length, 5);
    await learn.review(USER, today.recall.cards[0]!.id, true);
    assert.equal((await learn.today(USER)).recall.cards.length, 4);
  });
});

describe('výběr otázek a „neopakovat“', () => {
  test('videa se střídají, zábava až nakonec, oblíbené napřed; neopakovat otázku i celé video', async () => {
    const [a, b, c] = [await importVideo('LEARNVIDEO1'), await importVideo('LEARNVIDEO2'), await importVideo('FUNVIDEO001')];
    const three = { questions: [...QUESTIONS.questions, { question: 'Kolikrát týdně trénovat visy?', answer: 'Dvakrát.', start_s: 190 }] };
    const learn = learnService(fakeClient([modelResponse(three), modelResponse(three), modelResponse(three)]).client);
    await learn.generateMissing();
    // Přehled: první dvě videa učení, třetí zábava.
    const { rows: [profile] } = await db.query<{ id: string }>(
      `insert into overview_profiles (user_id, model, videos_used, watches_used, labeled_by) values ($1, 'm', 3, 3, 'test') returning id`, [USER]);
    const centroid = `[${Array(768).fill(0.01).join(',')}]`;
    for (const [video, kind, label] of [[a, 'learn', 'Trénink prstů'], [b, 'learn', 'Trénink prstů 2'], [c, 'fun', 'Lezecké výkony']] as const) {
      const { rows: [topic] } = await db.query<{ id: string }>(
        `insert into overview_topics (profile_id, position, label, kind, video_count, watch_count, share, trend, monthly, channels, centroid, example_video_ids)
         values ($1, 0, $2, $3, 1, 1, 0.3, 'steady', '{}', '[]', $4::vector, '[]') returning id`, [profile!.id, label, kind, centroid]);
      await db.query(`insert into overview_topic_videos (topic_id, video_id, similarity) values ($1, $2, 0.9)`, [topic!.id, video]);
    }
    now = new Date(Date.now() + 13 * 3600 * 1000);
    const today = await learn.today(USER);
    assert.deepEqual(today.recall.cards.map((x) => x.video.youtubeId), ['LEARNVIDEO1', 'LEARNVIDEO2', 'LEARNVIDEO1', 'LEARNVIDEO2', 'LEARNVIDEO1'],
      'střídání videí, zábava se do pěti nedostane');
    assert.equal(today.recall.cards[0]!.topic?.label, 'Trénink prstů');
    assert.deepEqual([today.recall.due, today.recall.dueFun], [6, 3]);

    // Oblíbené video jde napřed.
    await db.query(`insert into favorites (user_id, video_id) values ($1, $2)`, [USER, b]);
    assert.equal((await learn.today(USER)).recall.cards[0]!.video.youtubeId, 'LEARNVIDEO2');

    // Neopakovat jednu otázku, pak celé video.
    const first = (await learn.today(USER)).recall.cards[0]!;
    assert.deepEqual(await learn.dismiss(USER, first.id, { scope: 'card' }), { dismissed: 1 });
    assert.deepEqual(await learn.dismiss(USER, (await learn.today(USER)).recall.cards[0]!.id, { scope: 'video' }), { dismissed: 2 });
    const left = await learn.today(USER);
    assert.ok(!left.recall.cards.some((x) => x.video.youtubeId === 'LEARNVIDEO2'));
    assert.equal(left.recall.reviewedThisSession, 0, 'vyřazení se nepočítá do limitu posezení');
    await assert.rejects(learn.dismiss(USER, first.id, { scope: 'vse' }), /card, nebo video/);
    await assert.rejects(learn.dismiss('jiny', first.id, {}), /neexistuje/);
  });
});

describe('vyzkoušej', () => {
  test('nabídka: nejvýš 2 body z jednoho videa', async () => {
    const many = { ...NOTE, actions: [1, 2, 3, 4, 5].map((i) => ({ text: `Krok ${i}`, start_s: i * 10 })) };
    service = new ImportService({ repository: repo, analyzer: new StubAnalyzer(modelResponse({ segments: SEGMENTS, note: many })) });
    await importVideo('LEARNVIDEO1');
    await importVideo('LEARNVIDEO2');
    const offers = (await learnService(null).today(USER)).actions.offers;
    assert.equal(offers.length, 4);
    assert.deepEqual(offers.map((o) => o.text).sort(), ['Krok 1', 'Krok 1', 'Krok 2', 'Krok 2']);
  });

  test('body ze zápisku se nabízí; „zkusím“ se po týdnu vrátí s otázkou; výsledek jen u „zkusil“', async () => {
    await importVideo();
    const learn = learnService(null);
    const first = await learn.today(USER);
    assert.deepEqual(first.actions.offers.map((a) => a.text), [NOTE.actions[0]!.text, NOTE.actions[1]!.text]);
    assert.equal(first.actions.offers[0]!.url, 'https://www.youtube.com/watch?v=LEARNVIDEO1&t=190s');

    const [a, b] = first.actions.offers;
    await learn.updateAction(USER, a!.id, { status: 'planned' });
    await learn.updateAction(USER, b!.id, { status: 'skipped', outcome: 'tohle se zahodí' });
    const planned = await learn.today(USER);
    assert.equal(planned.actions.offers.length, 0);
    assert.deepEqual(planned.actions.planned.map((p) => p.id), [a!.id]);
    assert.equal(planned.actions.followUps.length, 0, 'ještě není týden');

    now = new Date(Date.now() + 8 * DAY);
    const week = await learn.today(USER);
    assert.deepEqual(week.actions.followUps.map((p) => p.id), [a!.id]);
    assert.equal(week.actions.planned.length, 0, 'návrat se neopakuje v plánovaných');

    const done = await learn.updateAction(USER, a!.id, { status: 'done', outcome: '  Po 2 týdnech vydržím o 3 s déle.  ' });
    assert.equal(done.outcome, 'Po 2 týdnech vydržím o 3 s déle.');
    assert.ok(done.resolvedAt);
    const skipped = await learnRepo.findAction(USER, b!.id);
    assert.equal(skipped!.outcome, null);

    await assert.rejects(learn.updateAction('jiny', a!.id, { status: 'done' }), /neexistuje/);
    await assert.rejects(learn.updateAction(USER, a!.id, { status: 'hotovo' }), /Stav musí být/);
  });
});

describe('HTTP', () => {
  test('GET /api/learn, hodnocení otázky a změna akce', async () => {
    await importVideo();
    const learn = learnService(fakeClient([modelResponse(QUESTIONS)]).client);
    await learn.generateMissing();
    now = new Date(Date.now() + 13 * 3600 * 1000);
    const server = createApp({ service, repository: repo, learn, userId: USER, model: 'stub', staticDir: null });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown) =>
      fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
      const state = (await (await fetch(`${base}/api/learn`)).json()) as any;
      assert.equal(state.recall.cards.length, 2);
      assert.equal(state.actions.offers.length, 2);
      const review = await post(`/api/learn/cards/${state.recall.cards[0].id}/review`, { knew: true });
      assert.equal(review.status, 200);
      const action = await post(`/api/learn/actions/${state.actions.offers[0].id}`, { status: 'planned' });
      assert.equal(((await action.json()) as any).status, 'planned');
      const bad = await post(`/api/learn/actions/${state.actions.offers[0].id}`, { status: 'x' });
      assert.equal(bad.status, 400);
    } finally {
      server.close();
    }
  });
});
