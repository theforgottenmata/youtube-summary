/**
 * Detekce novosti: co video přineslo proti tomu, co uživatel viděl dřív.
 *
 * Podobnost je kosinová mezi embeddingy samotných poznatků (gemini-embedding-001, 768 rozměrů).
 * Kalibrace 10. 12. 2026, česky:
 * - stejné tvrzení jinými slovy (4 ručně psané páry): 0,90–0,93,
 * - skutečná knihovna (20 videí, 134 segmentů s předchůdcem): stejné téma, jiná fakta 0,73–0,81;
 *   jiné téma 0,60–0,73; opakování stejné znalosti tam zatím není.
 */

export type SegmentNovelty = 'new' | 'related' | 'known';

/** Od této podobnosti jde o stejné tvrzení z jiného videa (mezi 0,81 a 0,90). */
export const KNOWN_FROM = 0.86;
/** Od této podobnosti segment rozšiřuje téma, které už znáš (nad pásmem jiných témat). */
export const RELATED_FROM = 0.74;

/**
 * Zařadí segment podle podobnosti k nejbližšímu segmentu z dřív viděných videí.
 * `null` = uživatel předtím nic analyzovaného neviděl, takže je to pro něj nové.
 */
export function classifySegment(similarity: number | null): SegmentNovelty {
  if (similarity === null || similarity < RELATED_FROM) return 'new';
  return similarity >= KNOWN_FROM ? 'known' : 'related';
}

export interface VideoNovelty {
  /** Podíl nových segmentů 0–1 (související se počítají napůl). */
  share: number;
  level: 'high' | 'some' | 'low';
  counts: Record<SegmentNovelty, number>;
}

/** Souhrn videa: kolik z něj je pro uživatele nového. */
export function summarizeNovelty(kinds: SegmentNovelty[]): VideoNovelty {
  const counts: Record<SegmentNovelty, number> = { new: 0, related: 0, known: 0 };
  for (const k of kinds) counts[k]++;
  const share = kinds.length === 0 ? 0 : (counts.new + counts.related * 0.5) / kinds.length;
  // 0,7: video se 2 novými a 5 rozšiřujícími segmenty (0,64) je „část nová“, ne „většina“.
  const level = share >= 0.7 ? 'high' : share >= 0.3 ? 'some' : 'low';
  return { share, level, counts };
}
