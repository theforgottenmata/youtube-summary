import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYouTubeId, timestampUrl } from '../src/domain/youtube.ts';

test('rozpozná běžné tvary odkazů', () => {
  const id = 'KoTG-0_smTE';
  for (const input of [
    id,
    `https://www.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/watch?v=${id}&t=522s&list=abc`,
    `youtube.com/watch?v=${id}`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}?si=xyz`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube.com/live/${id}`,
    `  https://youtu.be/${id}  `,
  ]) {
    assert.equal(parseYouTubeId(input), id, input);
  }
});

test('odmítne cizí domény a neplatná ID', () => {
  for (const input of [
    '',
    'https://example.com/watch?v=KoTG-0_smTE',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/channel/UC123',
    'https://youtube.com.evil.com/watch?v=KoTG-0_smTE',
    'javascript:alert(1)',
  ]) {
    assert.equal(parseYouTubeId(input), null, input);
  }
});

test('odkaz na čas se odvodí z uložené sekundy', () => {
  assert.equal(timestampUrl('KoTG-0_smTE', 522), 'https://www.youtube.com/watch?v=KoTG-0_smTE&t=522s');
  assert.equal(timestampUrl('KoTG-0_smTE', 0), 'https://www.youtube.com/watch?v=KoTG-0_smTE&t=0s');
});
