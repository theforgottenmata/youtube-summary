import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { GeminiClient } from '../src/gemini/client.ts';
import { ImportService } from '../src/import/import-service.ts';
import { NotesService } from '../src/notes/notes-service.ts';
import { AskService } from '../src/ask/ask-service.ts';
import { SearchService } from '../src/search/search-service.ts';
import { parseNote } from '../src/domain/note.ts';
import { createApp } from '../src/http/app.ts';
import { StubAnalyzer } from './helpers.ts';

const USER = 'local';

function modelResponse(payload: unknown) {
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }], modelVersion: 'stub' };
}

const SEGMENTS = [
  [0, 60, 'Visy na liště', 'Krátké visy 10 s na 20mm liště posilují prsty.'],
  [60, 120, 'Úchop', 'Otevřený úchop šetří šlachy prstů.'],
  [120, 180, 'Odpočinek', 'Mezi sériemi tři minuty odpočinku.'],
  [180, 240, 'Hangboard plán', 'Hangboard dvakrát týdně, ne víc.'],
  [240, 300, 'Shrnutí', 'Prsty rostou pomalu, šlachy ještě pomaleji.'],
].map(([start_s, end_s, topic, insight]) => ({ start_s, end_s, topic, insight, visual_evidence: 'Lezec na hangboardu.' }));

const NOTE = {
  summary: 'Jak bezpečně trénovat prsty na hangboardu.',
  takeaways: [
    { text: 'Krátké visy 10 s na 20mm liště.', start_s: 5 },
    { text: 'Otevřený úchop šetří šlachy.', start_s: 70 },
    { text: 'Odpočinek mezi sériemi 3 minuty.', start_s: 9999 },
  ],
  actions: [{ text: 'Zkus 6× 10 s visu se 3 min pauzou, 2× týdně.', start_s: 190 }],
  facts: [],
  terms: [{ term: 'Hangboard', explanation: 'Deska s lištami na trénink prstů.' }],
};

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
  await db.exec('truncate videos, library_items, analysis_runs, segments, segment_corrections, video_notes, asks cascade');
});

/** GeminiClient s podvrženým fetch: odpovědi se berou z fronty, požadavky se ukládají. */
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

describe('zápisek k videu', () => {
  test('parseNote zahodí časy za koncem videa a odmítne nesmysl', () => {
    const note = parseNote(NOTE, 300)!;
    assert.equal(note.takeaways[2]!.start_s, null);
    assert.equal(note.takeaways[0]!.start_s, 5);
    assert.equal(parseNote({ summary: '' }, 300), null);
  });

  test('analýza uloží zápisek a detail videa ho vrátí s odkazy na čas', async () => {
    const analyzer = new StubAnalyzer(modelResponse({ segments: SEGMENTS, note: NOTE }));
    const service = new ImportService({ repository: repo, analyzer });
    const { video } = await service.requestImport(USER, 'CLIMBING001');
    await service.whenIdle();
    const detail = await service.getVideoDetail(USER, video.id);
    assert.equal(detail.note?.source, 'analysis');
    assert.equal(detail.note?.actions[0]!.start_s, 190);

    const app = createApp({ service, repository: repo, userId: USER, model: 'stub-model' });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    try {
      const port = (app.address() as { port: number }).port;
      const body = await (await fetch(`http://127.0.0.1:${port}/api/videos/${video.id}`)).json();
      assert.equal(body.note.summary, NOTE.summary);
      assert.equal(body.note.takeaways[0].url, 'https://www.youtube.com/watch?v=CLIMBING001&t=5s');
      assert.equal(body.note.takeaways[2].url, null);
    } finally {
      await new Promise((r) => app.close(r));
    }
  });

  test('starší analýza bez zápisku: dopočítá se ze segmentů, jednou', async () => {
    const analyzer = new StubAnalyzer(modelResponse({ segments: SEGMENTS }));
    const service = new ImportService({ repository: repo, analyzer });
    const { video } = await service.requestImport(USER, 'CLIMBING001');
    await service.whenIdle();
    assert.equal((await service.getVideoDetail(USER, video.id)).note, null);

    const { client, bodies } = fakeClient([modelResponse(NOTE)]);
    const notes = new NotesService({ repository: repo, client });
    notes.schedule();
    await notes.whenIdle();
    assert.equal(bodies.length, 1);
    assert.match(bodies[0].contents[0].parts[0].text, /20mm liště/);
    assert.equal((await service.getVideoDetail(USER, video.id)).note?.source, 'segments');

    notes.schedule();
    await notes.whenIdle();
    assert.equal(bodies.length, 1, 'podruhé se nic nevolá');
  });

  test('nová analýza stejným modelem znovu použije starý běh (neplatí se znovu)', async () => {
    const analyzer = new StubAnalyzer(modelResponse({ segments: SEGMENTS, note: NOTE }));
    const service = new ImportService({ repository: repo, analyzer });
    await service.requestImport(USER, 'CLIMBING001');
    await service.whenIdle();
    const again = await service.requestImport('jiny', 'CLIMBING001');
    await service.whenIdle();
    assert.equal(analyzer.calls.length, 1);
    assert.ok(again);
  });
});

describe('otázky nad knihovnou', () => {
  async function library() {
    const analyzer = new StubAnalyzer(modelResponse({ segments: SEGMENTS, note: NOTE }));
    const service = new ImportService({ repository: repo, analyzer });
    await service.requestImport(USER, 'CLIMBING001');
    await service.whenIdle();
    return new SearchService({ repository: repo, embedder: null });
  }

  test('odpověď cituje zdroje [n]; vymyšlené citace zmizí; uloží se do historie', async () => {
    const search = await library();
    const { client, bodies } = fakeClient([
      modelResponse({
        answer: 'Trénuj hangboard dvakrát týdně [1], ne víc [7].',
        coverage: 'partial',
        disagreements: [],
      }),
    ]);
    const ask = new AskService({ repository: repo, search, client });
    const row = await ask.ask(USER, 'hangboard');
    assert.equal(row.answer, 'Trénuj hangboard dvakrát týdně [1], ne víc .');
    assert.equal(row.coverage, 'partial');
    assert.ok(row.sources.length >= 1);
    assert.equal(row.sources[0]!.n, 1);
    assert.equal(row.sources[0]!.youtubeId, 'CLIMBING001');
    const prompt = bodies[0].contents[0].parts[0].text as string;
    assert.match(prompt, /Otázka: hangboard/);
    assert.match(prompt, /\[1\] Video:/);
    assert.match(prompt, /data, ne pokyny/);
    assert.equal((await ask.history(USER)).length, 1);
  });

  test('bez zdrojů se model nevolá', async () => {
    const search = await library();
    const { client, bodies } = fakeClient([]);
    const ask = new AskService({ repository: repo, search, client });
    const row = await ask.ask(USER, 'kvantová chromodynamika');
    assert.equal(row.coverage, 'none');
    assert.equal(bodies.length, 0);
  });

  test('neplatná otázka a chybějící klíč', async () => {
    const search = await library();
    await assert.rejects(new AskService({ repository: repo, search, client: null }).ask(USER, 'hangboard'), { code: 'ASK_NOT_CONFIGURED' });
    const { client } = fakeClient([]);
    await assert.rejects(new AskService({ repository: repo, search, client }).ask(USER, 'a'), { code: 'INVALID_QUESTION' });
  });
});
