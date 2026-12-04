import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTakeoutText, parseTakeoutWatchHistory, TakeoutFormatError } from '../src/history/takeout.ts';
import { parseTakeoutDate } from '../src/history/takeout-html.ts';
import { fixture } from './helpers.ts';

test('přečte zhlédnutí a přeskočí odstraněná videa, reklamy a ostatní aktivity', () => {
  const result = parseTakeoutWatchHistory(fixture('takeout-watch-history.synthetic.json'));
  assert.deepEqual(result.stats, { total: 8, removed: 1, ads: 1, invalid: 2 });
  assert.deepEqual(
    result.entries.map((e) => [e.youtubeId, e.title, e.channelName, e.product]),
    [
      ['TESTVIDEO01', 'Syntetické video o lezení', 'Syntetický kanál', 'YouTube'],
      ['TESTVIDEO01', 'Syntetické video o lezení', 'Syntetický kanál', 'YouTube'],
      ['TESTMUSIC01', 'Syntetická skladba', 'Syntetický interpret - Topic', 'YouTube Music'],
      ['TESTPRIV001', null, null, 'YouTube'],
    ],
  );
  assert.equal(result.entries[0]!.watchedAt, '2026-11-30T19:05:12.345Z');
  assert.equal(result.firstWatchedAt, '2026-11-02T08:00:00.000Z');
  assert.equal(result.lastWatchedAt, '2026-11-30T19:05:12.345Z');
});

test('odstraní lokalizovanou předponu titulku', () => {
  const entry = (title: string) => ({ title, titleUrl: 'https://youtu.be/TESTVIDEO01', time: '2026-01-01T00:00:00Z' });
  const titles = parseTakeoutWatchHistory([entry('Watched A'), entry('Zhlédnuto: B'), entry('Bez předpony')]).entries.map(
    (e) => e.title,
  );
  assert.deepEqual(titles, ['A', 'B', 'Bez předpony']);
});

test('srozumitelné chyby pro špatný soubor', () => {
  const code = (content: string) => {
    try {
      parseTakeoutText(content);
      return 'OK';
    } catch (error) {
      return (error as TakeoutFormatError).code;
    }
  };
  assert.equal(code('<!DOCTYPE html><html><body>Jiná stránka</body></html>'), 'NOT_A_HISTORY');
  assert.equal(code('{not json'), 'INVALID_JSON');
  assert.equal(code('{"segments":[]}'), 'NOT_A_HISTORY');
  assert.equal(code('[{"foo":1},{"bar":2}]'), 'NOT_A_HISTORY');
  assert.equal(code('﻿[]'), 'OK');
});

test('HTML export (výchozí formát Takeout) dá stejné záznamy jako JSON', () => {
  const html = readFileSync(new URL('./fixtures/takeout-watch-history.synthetic.html', import.meta.url), 'utf8');
  const result = parseTakeoutText(html);
  assert.deepEqual(result.stats, { total: 6, removed: 1, ads: 1, invalid: 1 });
  assert.deepEqual(
    result.entries.map((e) => [e.youtubeId, e.title, e.channelName, e.channelUrl, e.product, e.watchedAt]),
    [
      ['TESTVIDEO01', 'Syntetické video o lezení & síle prstů', 'Syntetický kanál', 'https://www.youtube.com/channel/UCsynthetic1', 'YouTube', '2026-12-04T11:39:01.000Z'],
      ['TESTVIDEO01', 'Syntetické video o lezení & síle prstů', 'Syntetický kanál', 'https://www.youtube.com/channel/UCsynthetic1', 'YouTube', '2026-07-20T16:38:11.000Z'],
      ['TESTPRIV001', null, null, null, 'YouTube', '2026-12-03T08:05:00.000Z'],
    ],
  );
});

test('datum z Takeout: české i anglické, místní čas včetně letního', () => {
  assert.equal(parseTakeoutDate('4. 12. 2026 12:39:01 SEČ'), '2026-12-04T11:39:01.000Z');
  assert.equal(parseTakeoutDate('20. 7. 2026 18:38:11 SEČ'), '2026-07-20T16:38:11.000Z');
  assert.equal(parseTakeoutDate('20. 7. 2026 18:38:11 SELČ'), '2026-07-20T16:38:11.000Z');
  assert.equal(parseTakeoutDate('29. 3. 2026 2:30:00 SEČ') !== null, true, 'neexistující čas při přechodu na letní čas nespadne');
  assert.equal(parseTakeoutDate('Dec 4, 2026, 12:39:01 PM CET'), '2026-12-04T11:39:01.000Z');
  assert.equal(parseTakeoutDate('Jul 20, 2026, 6:38:11\u202fPM CEST'), '2026-07-20T16:38:11.000Z');
  assert.equal(parseTakeoutDate('Dec 4, 2026, 12:05:00 AM UTC'), '2026-12-04T00:05:00.000Z');
  assert.equal(parseTakeoutDate('4. 12. 2026 12:39:01 XYZ'), null);
  assert.equal(parseTakeoutDate('32. 1. 2026 12:00:00 SEČ'), null);
  assert.equal(parseTakeoutDate('Syntetický kanál'), null);
});
