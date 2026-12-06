import { z } from 'zod';

/** Zápisek k videu: krátký, konkrétní, s odkazy na čas. Sdílený tvar pro analýzu i dopočet. */
const Timed = z.object({
  text: z.string().trim().min(1).max(500),
  start_s: z.number().int().nonnegative().nullable().optional(),
});

export const NoteSchema = z.object({
  summary: z.string().trim().min(1).max(600),
  takeaways: z.array(Timed).min(1).max(6),
  actions: z.array(Timed).max(6).default([]),
  facts: z.array(Timed).max(8).default([]),
  terms: z
    .array(z.object({ term: z.string().trim().min(1).max(100), explanation: z.string().trim().min(1).max(300) }))
    .max(8)
    .default([]),
});

export interface TimedItem {
  text: string;
  start_s: number | null;
}
export interface Note {
  summary: string;
  takeaways: TimedItem[];
  actions: TimedItem[];
  facts: TimedItem[];
  terms: Array<{ term: string; explanation: string }>;
}

/** JSON schéma pro strukturovaný výstup modelu. */
const TIMED_JSON = {
  type: 'object',
  properties: {
    text: { type: 'string' },
    start_s: { type: 'integer', minimum: 0, description: 'Sekunda ve videu, kde to zaznělo (pokud jde určit).' },
  },
  required: ['text'],
} as const;

export const NOTE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'O čem video je a proč je užitečné, 1–2 věty.' },
    takeaways: { type: 'array', minItems: 3, maxItems: 5, items: TIMED_JSON, description: 'Hlavní myšlenky vlastními slovy.' },
    actions: { type: 'array', maxItems: 5, items: TIMED_JSON, description: 'Konkrétní kroky k vyzkoušení (čísla, dávkování, postup). Prázdné, pokud video žádné nedává.' },
    facts: { type: 'array', maxItems: 6, items: TIMED_JSON, description: 'Konkrétní fakta, čísla a tvrzení.' },
    terms: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        properties: { term: { type: 'string' }, explanation: { type: 'string' } },
        required: ['term', 'explanation'],
      },
      description: 'Odborné pojmy z videa s krátkým vysvětlením.',
    },
  },
  required: ['summary', 'takeaways', 'actions', 'facts', 'terms'],
} as const;

export const NOTE_INSTRUCTIONS = [
  'Zápisek (pole note) piš česky, stručně a konkrétně, jako poznámky pro sebe:',
  '- summary: o čem video je a proč je užitečné, 1–2 věty,',
  '- takeaways: 3–5 hlavních myšlenek vlastními slovy (ne přepis),',
  '- actions: konkrétní kroky k vyzkoušení včetně čísel (opakování, časy, dávky); jen pokud je video opravdu dává,',
  '- facts: konkrétní fakta, čísla a tvrzení,',
  '- terms: odborné pojmy s krátkým vysvětlením.',
  'U každé položky uveď start_s (sekunda, kde to ve videu zaznělo), pokud jde určit.',
  'Nevymýšlej nic, co ve videu nezaznělo.',
].join('\n');

/**
 * Ověří zápisek; časy mimo délku videa (podle posledního segmentu) se zahodí, ne celý zápisek.
 * Vrací null, když zápisek chybí nebo nemá požadovaný tvar.
 */
export function parseNote(value: unknown, maxSecond: number | null): Note | null {
  const parsed = NoteSchema.safeParse(value);
  if (!parsed.success) return null;
  const fix = (items: Array<{ text: string; start_s?: number | null | undefined }>): TimedItem[] =>
    items.map((i) => ({
      text: i.text,
      start_s: i.start_s != null && (maxSecond === null || i.start_s <= maxSecond) ? i.start_s : null,
    }));
  return {
    summary: parsed.data.summary,
    takeaways: fix(parsed.data.takeaways),
    actions: fix(parsed.data.actions),
    facts: fix(parsed.data.facts),
    terms: parsed.data.terms,
  };
}
