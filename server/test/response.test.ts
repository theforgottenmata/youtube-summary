import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractModelOutput, videoTokenCount, type ExtractedOutput } from '../src/gemini/response.ts';
import { validateSegmentsPayload } from '../src/domain/segments.ts';
import { fixture } from './helpers.ts';

function check(name: string) {
  const out = extractModelOutput(fixture(name));
  return { out, validation: validateSegmentsPayload(out.payload) };
}

test('výsledek přímého volání (generateContent) projde', () => {
  const { out, validation } = check('api-generate-content.synthetic.json');
  assert.equal(out.shape, 'generateContent');
  assert.equal(out.usageMetadata?.totalTokenCount, 95361);
  assert.equal(videoTokenCount(out.usageMetadata), 88172);
  assert.equal(validation.ok, true);
  assert.equal(validation.ok && validation.segments.length, 8);
});

test('vytažený záznam přímého volání projde', () => {
  const { out, validation } = check('api-extracted.synthetic.json');
  assert.equal(out.shape, 'extracted');
  assert.equal(validation.ok, true);
});

test('úspěšná dávka s prázdnými segmenty selže', () => {
  for (const name of ['batch-job.synthetic.json', 'batch-extracted.synthetic.json']) {
    const { out, validation } = check(name);
    assert.equal(out.providerState, 'JOB_STATE_SUCCEEDED', name);
    assert.equal(out.usageMetadata?.totalTokenCount, 95983, name);
    assert.equal(validation.ok, false, name);
    assert.deepEqual(!validation.ok && validation.issues.map((i) => i.code), ['SEGMENTS_EMPTY'], name);
  }
});

test('starší tvar dávky (metadata.output.inlinedResponses)', () => {
  const inner = (fixture('batch-job.synthetic.json') as { dest: { inlinedResponses: unknown[] } }).dest.inlinedResponses;
  const out: ExtractedOutput = extractModelOutput({
    name: 'batches/x',
    metadata: { state: 'BATCH_STATE_SUCCEEDED', output: { inlinedResponses: { inlinedResponses: inner } } },
    done: true,
  });
  assert.equal(out.shape, 'batch');
  assert.equal(out.providerState, 'BATCH_STATE_SUCCEEDED');
});

function response(text: string, finishReason = 'STOP') {
  return { candidates: [{ content: { parts: [{ text }] }, finishReason }] };
}

test('chybové tvary odpovědi', () => {
  const code = (json: unknown) => {
    try {
      extractModelOutput(json);
      return 'OK';
    } catch (error) {
      return (error as { code: string }).code;
    }
  };
  assert.equal(code(response('{"segments":[', 'MAX_TOKENS')), 'UNEXPECTED_FINISH_REASON');
  assert.equal(code(response('not json')), 'INVALID_JSON');
  assert.equal(code(response('  ')), 'EMPTY_TEXT');
  assert.equal(code({ candidates: [] }), 'NO_CANDIDATES');
  assert.equal(code({ promptFeedback: { blockReason: 'SAFETY' } }), 'PROMPT_BLOCKED');
  assert.equal(code({ foo: 1 }), 'UNKNOWN_SHAPE');
  assert.equal(code('x'), 'NOT_AN_OBJECT');
  assert.equal(code({ state: 'JOB_STATE_SUCCEEDED', dest: { inlinedResponses: [] } }), 'UNEXPECTED_BATCH_SIZE');
  assert.equal(code({ dest: { inlinedResponses: [{ error: { code: 400 } }] } }), 'BATCH_ITEM_ERROR');
});

test('myšlenkové části (thought) se do výstupu nepočítají', () => {
  const out = extractModelOutput({
    candidates: [
      { content: { parts: [{ text: 'přemýšlím…', thought: true }, { text: '{"segments":[]}' }] }, finishReason: 'STOP' },
    ],
  });
  assert.deepEqual(out.payload, { segments: [] });
});
