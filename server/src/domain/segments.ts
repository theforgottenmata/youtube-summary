import { z } from 'zod';

/**
 * Segment tak, jak ho vrací model. Názvy polí odpovídají JSON Schema v zadání pro Gemini,
 * aby šel výstup uložit bez přejmenování a zpětně porovnat se surovou odpovědí.
 */
export const SegmentSchema = z.strictObject({
  start_s: z.number().int().nonnegative(),
  end_s: z.number().int().nonnegative(),
  topic: z.string().trim().min(1),
  insight: z.string().trim().min(1),
  visual_evidence: z.string().trim().min(1),
});

export type Segment = z.infer<typeof SegmentSchema>;

export interface SegmentRules {
  minSegments: number;
  maxSegments: number;
}

/** Pravidla ověřeného zadání pro testovací video: 5–8 segmentů. */
export const DEFAULT_SEGMENT_RULES: SegmentRules = { minSegments: 5, maxSegments: 8 };

export type ValidationCode =
  | 'NOT_AN_OBJECT'
  | 'SEGMENTS_MISSING'
  | 'SEGMENTS_EMPTY'
  | 'TOO_FEW_SEGMENTS'
  | 'TOO_MANY_SEGMENTS'
  | 'INVALID_FIELD'
  | 'START_NOT_BEFORE_END'
  | 'OUT_OF_ORDER'
  | 'OVERLAP';

export interface ValidationIssue {
  code: ValidationCode;
  /** Cesta v JSON, např. `segments[3].end_s`. */
  path: string;
  message: string;
}

export type SegmentValidationResult =
  | { ok: true; segments: Segment[] }
  | { ok: false; issues: ValidationIssue[] };

function formatPath(path: ReadonlyArray<PropertyKey>): string {
  return path.reduce<string>((acc, key) => {
    if (typeof key === 'number') return `${acc}[${key}]`;
    return acc ? `${acc}.${String(key)}` : String(key);
  }, '');
}

/**
 * Ověří výstup modelu před uložením. Vrací všechny nalezené problémy najednou,
 * aby šlo v detailu importu ukázat, co přesně je špatně.
 *
 * Prázdné `segments` je chyba, i když poskytovatel hlásí úspěšný stav (viz Batch API).
 */
export function validateSegmentsPayload(
  payload: unknown,
  rules: SegmentRules = DEFAULT_SEGMENT_RULES,
): SegmentValidationResult {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: false, issues: [{ code: 'NOT_AN_OBJECT', path: '', message: 'Výstup modelu není JSON objekt.' }] };
  }

  const rawSegments = (payload as Record<string, unknown>)['segments'];
  if (!Array.isArray(rawSegments)) {
    return {
      ok: false,
      issues: [{ code: 'SEGMENTS_MISSING', path: 'segments', message: 'Chybí pole `segments`.' }],
    };
  }
  if (rawSegments.length === 0) {
    return {
      ok: false,
      issues: [
        {
          code: 'SEGMENTS_EMPTY',
          path: 'segments',
          message: 'Model vrátil prázdné `segments`. Import je neúspěšný i při úspěšném stavu poskytovatele.',
        },
      ],
    };
  }

  const issues: ValidationIssue[] = [];

  if (rawSegments.length < rules.minSegments) {
    issues.push({
      code: 'TOO_FEW_SEGMENTS',
      path: 'segments',
      message: `Očekáváno alespoň ${rules.minSegments} segmentů, přišlo ${rawSegments.length}.`,
    });
  }
  if (rawSegments.length > rules.maxSegments) {
    issues.push({
      code: 'TOO_MANY_SEGMENTS',
      path: 'segments',
      message: `Očekáváno nejvýše ${rules.maxSegments} segmentů, přišlo ${rawSegments.length}.`,
    });
  }

  const parsed: Array<Segment | null> = rawSegments.map((raw, index) => {
    const result = SegmentSchema.safeParse(raw);
    if (result.success) return result.data;
    for (const issue of result.error.issues) {
      issues.push({
        code: 'INVALID_FIELD',
        path: formatPath(['segments', index, ...issue.path]),
        message: issue.message,
      });
    }
    return null;
  });

  let previous: { index: number; segment: Segment } | null = null;
  for (const [index, segment] of parsed.entries()) {
    if (!segment) continue;
    if (segment.start_s >= segment.end_s) {
      issues.push({
        code: 'START_NOT_BEFORE_END',
        path: `segments[${index}]`,
        message: `Začátek (${segment.start_s} s) musí být před koncem (${segment.end_s} s).`,
      });
    }
    if (previous) {
      if (segment.start_s < previous.segment.start_s) {
        issues.push({
          code: 'OUT_OF_ORDER',
          path: `segments[${index}].start_s`,
          message: `Segment začíná (${segment.start_s} s) dříve než předchozí segment [${previous.index}] (${previous.segment.start_s} s).`,
        });
      } else if (segment.start_s < previous.segment.end_s) {
        issues.push({
          code: 'OVERLAP',
          path: `segments[${index}].start_s`,
          message: `Segment začíná (${segment.start_s} s) před koncem předchozího segmentu [${previous.index}] (${previous.segment.end_s} s).`,
        });
      }
    }
    previous = { index, segment };
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, segments: parsed as Segment[] };
}
