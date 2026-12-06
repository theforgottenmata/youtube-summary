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
