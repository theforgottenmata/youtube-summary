import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSegmentsPayload, type Segment } from '../src/domain/segments.ts';

function seg(start: number, end: number, extra: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return { start_s: start, end_s: end, topic: 'T', insight: 'I', visual_evidence: 'V', ...extra };
}
const five = () => [seg(0, 10), seg(10, 20), seg(20, 30), seg(35, 40), seg(40, 50)];

function codes(payload: unknown): string[] {
  const result = validateSegmentsPayload(payload);
  return result.ok ? [] : result.issues.map((i) => i.code);
}

describe('validateSegmentsPayload', () => {
  test('přijme 5–8 seřazených nepřekrývajících se segmentů (mezery jsou povolené)', () => {
    const result = validateSegmentsPayload({ segments: five() });
    assert.equal(result.ok, true);
    assert.equal((result as { segments: Segment[] }).segments.length, 5);
    assert.equal(validateSegmentsPayload({ segments: [...five(), seg(50, 60), seg(60, 70), seg(70, 80)] }).ok, true);
  });

  test('prázdné segments je chyba', () => {
    assert.deepEqual(codes({ segments: [] }), ['SEGMENTS_EMPTY']);
  });

  test('chybějící segments nebo jiný typ', () => {
    assert.deepEqual(codes({}), ['SEGMENTS_MISSING']);
    assert.deepEqual(codes({ segments: 'x' }), ['SEGMENTS_MISSING']);
    assert.deepEqual(codes([]), ['NOT_AN_OBJECT']);
    assert.deepEqual(codes(null), ['NOT_AN_OBJECT']);
  });

  test('počet segmentů mimo 5–8', () => {
    assert.deepEqual(codes({ segments: five().slice(0, 4) }), ['TOO_FEW_SEGMENTS']);
    const nine = Array.from({ length: 9 }, (_, i) => seg(i * 10, i * 10 + 10));
    assert.deepEqual(codes({ segments: nine }), ['TOO_MANY_SEGMENTS']);
  });

  test('povinná pole a typy', () => {
    const segments = five();
    delete segments[1]!['topic'];
    segments[2]!['insight'] = '   ';
    segments[3]!['start_s'] = 35.5;
    segments[4]!['end_s'] = '50';
    const result = validateSegmentsPayload({ segments });
    assert.equal(result.ok, false);
    const paths = (result as { issues: Array<{ path: string; code: string }> }).issues.map((i) => i.path);
    assert.ok(paths.includes('segments[1].topic'));
    assert.ok(paths.includes('segments[2].insight'));
    assert.ok(paths.includes('segments[3].start_s'));
    assert.ok(paths.includes('segments[4].end_s'));
  });

  test('záporné časy a neznámá pole', () => {
    const segments = five();
    segments[0] = seg(-1, 10);
    segments[1] = seg(10, 20, { extra: true });
    assert.deepEqual(codes({ segments }), ['INVALID_FIELD', 'INVALID_FIELD']);
  });

  test('začátek musí být před koncem', () => {
    const segments = five();
    segments[2] = seg(30, 30);
    assert.ok(codes({ segments }).includes('START_NOT_BEFORE_END'));
  });

  test('pořadí a překryv', () => {
    const outOfOrder = five();
    outOfOrder[3] = seg(5, 8);
    assert.ok(codes({ segments: outOfOrder }).includes('OUT_OF_ORDER'));

    const overlap = five();
    overlap[2] = seg(15, 30);
    assert.deepEqual(codes({ segments: overlap }), ['OVERLAP']);
  });

  test('ořízne mezery v textu', () => {
    const segments = five();
    segments[0]!['topic'] = '  Úvod ';
    const result = validateSegmentsPayload({ segments });
    assert.equal(result.ok && result.segments[0]!.topic, 'Úvod');
  });
});
