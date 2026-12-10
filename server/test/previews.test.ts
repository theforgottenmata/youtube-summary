import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { GeminiClient } from '../src/gemini/client.ts';
import { ImportService } from '../src/import/import-service.ts';
import { createApp } from '../src/http/app.ts';
import { parsePreview, PreviewService } from '../src/takeaways/preview-service.ts';
import { SPEECH_FPS } from '../src/takeaways/speech.ts';

const USER = 'local';
const PREVIEW = {
  summary: 'Video vysvětluje, co jsou AI agenti a kde se v praxi používají.',
  points: [
    { text: 'Agent sám volí nástroje a kroky.', start_s: 30 },
    { text: 'Použití v IoT a RAG.', start_s: 200 },
    { text: 'Čas za koncem videa.', start_s: 99999 },
  ],
  terms: [{ term: 'RAG', explanation: 'Model si před odpovědí dohledá podklady.' }],
};

function modelResponse(payload: unknown) {
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }], modelVersion: 'stub' };
}
function fakeClient(responses: unknown[], delayMs = 0) {
  const bodies: any[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const next = responses.shift();
    if (next === undefined) throw new Error('nečekané volání');
    return Response.json(next);
  }) as typeof fetch;
  return { client: new GeminiClient({ apiKey: 'k', model: 'gemini-test', fetchImpl }), bodies };
}

let db: PGlite;
before(async () => {
  db = await openDatabase(null);
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec('truncate video_previews, feed_items cascade');
});

async function feedItem(youtubeId: string, durationS: number) {
  await db.query(
    `insert into feed_items (user_id, youtube_id, source, title, channel_name, duration_s, view_count) values ($1, $2, 'topic', 'AI Agents Explained', 'IBM Technology', $3, 1200000)`,
    [USER, youtubeId, durationS],
  );
}

describe('náhled před puštěním', () => {
  test('parsePreview: čas za koncem videa pryč, nesmysl = null', () => {
    const out = parsePreview(PREVIEW, 600)!;
    assert.deepEqual(out.points.map((p) => p.start_s), [30, 200, null]);
    assert.equal(parsePreview({ summary: 'x' }, 600), null);
  });

  test('z řeči videa jednou; druhé otevření a souběžné kliknutí nic neplatí', async () => {
    await feedItem('AIAGENTS001', 540);
    const { client, bodies } = fakeClient([modelResponse(PREVIEW)], 20);
    const service = new PreviewService({ db, client });
    const empty = await service.get(USER, 'AIAGENTS001');
    assert.equal(empty.preview, null);
    assert.equal(empty.video.title, 'AI Agents Explained');
    assert.equal(empty.estimatedTokens, 18000, '~2 tis. tokenů za minutu');

    const [a, b] = await Promise.all([service.create(USER, 'AIAGENTS001'), service.create(USER, 'AIAGENTS001')]);
    assert.equal(bodies.length, 1, 'dvojklik = jedno volání');
    assert.deepEqual(a, b);
    assert.equal(a.points[0]!.url, 'https://www.youtube.com/watch?v=AIAGENTS001&t=30s');
    assert.equal(a.points[2]!.url, null);
    assert.deepEqual(bodies[0].contents[0].parts[0].videoMetadata, { fps: SPEECH_FPS });
    assert.equal(bodies[0].generationConfig.mediaResolution, 'MEDIA_RESOLUTION_LOW');

    await service.create(USER, 'AIAGENTS001');
    assert.equal(bodies.length, 1, 'uložený náhled se znovu neplatí');
    assert.equal((await service.get(USER, 'AIAGENTS001')).preview?.summary, PREVIEW.summary);
  });

  test('dlouhé video jen po potvrzení; neplatné ID; nečitelný výstup se neuloží', async () => {
    await feedItem('LONGVIDEO01', 2 * 3600);
    const { client, bodies } = fakeClient([modelResponse({ nonsense: 1 }), modelResponse(PREVIEW)]);
    const service = new PreviewService({ db, client });
    assert.equal((await service.get(USER, 'LONGVIDEO01')).needsConfirm, true);
    await assert.rejects(service.create(USER, 'LONGVIDEO01'), /potvrď/);
    assert.equal(bodies.length, 0);
    await assert.rejects(service.create(USER, 'LONGVIDEO01', true), /čitelný/);
    assert.equal((await service.get(USER, 'LONGVIDEO01')).preview, null, 'nečitelné se neuloží, jde zkusit znovu');
    assert.ok(await service.create(USER, 'LONGVIDEO01', true));
    await assert.rejects(service.get(USER, 'x'), /Neplatné/);
  });

  test('HTTP: GET a POST /api/previews/:id', async () => {
    await feedItem('AIAGENTS001', 540);
    const repository = new Repository(db);
    const previews = new PreviewService({ db, client: fakeClient([modelResponse(PREVIEW)]).client });
    const server = createApp({ service: new ImportService({ repository, analyzer: null }), repository, previews, userId: USER, model: null, staticDir: null });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      assert.equal(((await (await fetch(`${base}/api/previews/AIAGENTS001`)).json()) as any).preview, null);
      const made = await fetch(`${base}/api/previews/AIAGENTS001`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(made.status, 200);
      assert.equal(((await made.json()) as any).preview.terms[0].term, 'RAG');
    } finally {
      server.close();
    }
  });
});
