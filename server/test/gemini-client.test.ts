import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiClient, ProviderError } from '../src/gemini/client.ts';

const KEY = 'test-key-123';

function fakeFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { impl, calls };
}

test('posílá YouTube URL ve fileData a klíč jen v hlavičce', async () => {
  const { impl, calls } = fakeFetch(200, { candidates: [] });
  const client = new GeminiClient({ apiKey: KEY, model: 'gemini-4-hydrogen', fetchImpl: impl });
  await client.analyze('https://www.youtube.com/watch?v=KoTG-0_smTE');

  const call = calls[0]!;
  assert.match(call.url, /\/models\/gemini-4-hydrogen:generateContent$/);
  assert.ok(!call.url.includes(KEY));
  assert.equal((call.init.headers as Record<string, string>)['x-goog-api-key'], KEY);
  const body = JSON.parse(String(call.init.body));
  assert.equal(body.contents[0].parts[0].fileData.fileUri, 'https://www.youtube.com/watch?v=KoTG-0_smTE');
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(body.generationConfig.responseJsonSchema.required, ['segments', 'note']);
});

test('chyba poskytovatele se převede na ProviderError bez klíče', async () => {
  const { impl } = fakeFetch(400, { error: { status: 'FAILED_PRECONDITION', message: 'Billing required' } });
  const client = new GeminiClient({ apiKey: KEY, model: 'gemini-4-hydrogen', fetchImpl: impl });
  await assert.rejects(client.analyze('https://www.youtube.com/watch?v=KoTG-0_smTE'), (error: unknown) => {
    assert.ok(error instanceof ProviderError);
    assert.equal(error.code, 'PROVIDER_FAILED_PRECONDITION');
    assert.equal(error.httpStatus, 400);
    assert.ok(!error.message.includes(KEY));
    return true;
  });
});

test('úspora: řidší snímky videa a nízké přemýšlení, jen kde to model umí', async () => {
  const { impl, calls } = fakeFetch(200, { candidates: [] });
  const client = new GeminiClient({ apiKey: KEY, model: 'gemini-4-hydrogen', fetchImpl: impl, analysisFps: 0.2, thinkingLevel: 'low' });
  await client.analyze('https://www.youtube.com/watch?v=KoTG-0_smTE');
  await client.generate({ contents: [], generationConfig: { responseMimeType: 'application/json' } });
  await client.generate({ contents: [], generationConfig: { thinkingConfig: { thinkingLevel: 'high' } } });
  const [video, text, own] = calls.map((c) => JSON.parse(String(c.init.body)));
  assert.deepEqual(video.contents[0].parts[0].videoMetadata, { fps: 0.2 });
  assert.deepEqual(video.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  assert.equal(text.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(text.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  assert.deepEqual(own.generationConfig.thinkingConfig, { thinkingLevel: 'high' }, 'vlastní nastavení požadavku má přednost');

  await client.analyze('https://www.youtube.com/watch?v=KoTG-0_smTE', { depth: 'full' });
  const full = JSON.parse(String(calls[3]!.init.body));
  assert.equal(full.contents[0].parts[0].videoMetadata, undefined, 'vybrané video: snímek každou vteřinu (výchozí API)');

  const old = fakeFetch(200, { candidates: [] });
  await new GeminiClient({ apiKey: KEY, model: 'gemini-2.5-flash', fetchImpl: old.impl, thinkingLevel: 'low' }).analyze('https://youtu.be/x');
  const body = JSON.parse(String(old.calls[0]!.init.body));
  assert.equal(body.generationConfig.thinkingConfig, undefined, 'starší model thinkingLevel nedostane');
  assert.equal(body.contents[0].parts[0].videoMetadata, undefined, 'bez nastavení výchozí snímkování');
});
