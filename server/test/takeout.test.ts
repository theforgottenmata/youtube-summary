import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTakeoutText, parseTakeoutWatchHistory, TakeoutFormatError } from '../src/history/takeout.ts';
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
  assert.equal(code('<!DOCTYPE html><html>…'), 'HTML_NOT_SUPPORTED');
  assert.equal(code('{not json'), 'INVALID_JSON');
  assert.equal(code('{"segments":[]}'), 'NOT_A_HISTORY');
  assert.equal(code('[{"foo":1},{"bar":2}]'), 'NOT_A_HISTORY');
  assert.equal(code('﻿[]'), 'OK');
});
