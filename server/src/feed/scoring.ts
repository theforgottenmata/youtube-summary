import { dot } from '../discover/clustering.ts';

const DAY = 86_400_000;

/** Téma vkusu: dlouhodobé (Přehled) nebo aktuální (Objevuj). */
export interface TasteTopic {
  label: string;
  centroid: number[];
  /** Relativní váha 0–1 (nejsilnější téma = 1). */
  weight: number;
  current: boolean;
  /** Vzdělávací téma (true), zábava (false), neznámé (null). */
  learning?: boolean | null;
  /**
   * Cíl uživatele: název jako dotaz. Když je zadaný, shoda se měří přímo podobností k dotazu
   * (`goalMatch`), ne přebytkem nad průměrem – krátký název by jinak nevážil nic.
   */
  query?: number[] | null;
}

/** Shoda videa s cílem (dotaz): 0,64 a méně = nic, 0,74 a víc = plná (kalibrace 10. 12. 2026). */
export function goalMatch(sim: number): number {
  return Math.max(0, Math.min(1, (sim - 0.64) / 0.1));
}

export interface ChannelTaste {
  name: string | null;
  /** 0–1, nejoblíbenější kanál = 1. */
  affinity: number;
  completion: number | null;
  completionSamples: number;
}

export interface ScoringContext {
  now: Date;
  topics: TasteTopic[];
  /**
   * Průměrný směr sledování (vážený střed dlouhodobých témat). Zájem se měří jako přebytek
   * podobnosti k tématu nad podobností k průměru: široké „sběrné“ téma má střed blízko průměru,
   * takže by jinak bylo podobné všemu a přebilo konkrétní témata.
   */
  mean: number[] | null;
  /** Podle ID kanálu (UC…). */
  channels: Map<string, ChannelTaste>;
  liked: number[][];
  disliked: number[][];
}

export interface Scorable {
  embedding: number[] | null;
  channel_id: string | null;
  published_at: Date | null;
  view_count: number | null;
  like_count: number | null;
}

/**
 * Kosinová podobnost → 0–1. Kalibrace na gemini-embedding-001: příbuzné texty ~0,68–0,74,
 * nesouvisející ~0,52–0,64.
 */
export function relevance(sim: number): number {
  return Math.max(0, Math.min(1, (sim - 0.55) / 0.25));
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** Přebytek podobnosti nad průměrem, při kterém je shoda s tématem „plná“. */
export const EXCESS_FULL = 0.12;

export const WEIGHTS = { interest: 0.45, channel: 0.25, fresh: 0.15, quality: 0.15 } as const;

/**
 * Jak blízko je video jinému (ohodnocenému) videu: přebytek podobnosti nad průměrem sledování,
 * velmi blízká videa (≥ 0,85, skoro stejné téma) vždy. 0–1.
 */
export function closeness(vec: number[], other: number[], base: number | null): number {
  const sim = dot(vec, other);
  const near = clamp01((sim - 0.85) / 0.1);
  return base === null ? Math.max(relevance(sim), near) : Math.max(clamp01((sim - base) / (EXCESS_FULL * 1.5)), near);
}

/** Skóre kandidáta (0–~1,1) a 1–3 lidsky čitelné důvody. */
export function scoreItem(
  item: Scorable,
  ctx: ScoringContext,
): { score: number; reasons: string[]; parts: Record<string, number>; learning: boolean } {
  const vec = item.embedding;

  let interest = 0;
  let bestTopic: TasteTopic | null = null;
  if (vec) {
    const base = ctx.mean ? dot(vec, ctx.mean) : null;
    for (const t of ctx.topics) {
      const sim = dot(vec, t.centroid);
      const match = t.query
        ? goalMatch(dot(vec, t.query))
        : base === null
          ? relevance(sim)
          : clamp01((sim - base) / EXCESS_FULL) * Math.min(1, relevance(sim) * 2);
      const value = match * (0.6 + 0.4 * t.weight);
      if (value > interest) {
        interest = value;
        bestTopic = t;
      }
    }
  }

  const ch = item.channel_id ? ctx.channels.get(item.channel_id) : undefined;
  let channel = ch?.affinity ?? 0;
  if (ch && ch.completion !== null && ch.completionSamples >= 2) channel = clamp01(channel * (0.5 + ch.completion));

  const ageDays = item.published_at ? Math.max(0, (ctx.now.getTime() - item.published_at.getTime()) / DAY) : null;
  const fresh = ageDays === null ? 0.3 : 0.5 ** (ageDays / 14);

  const views = item.view_count ?? 0;
  const viewScore = clamp01(Math.log10(views + 1) / 6.5);
  const quality =
    item.like_count !== null && views > 0 ? viewScore * 0.6 + clamp01(item.like_count / views / 0.04) * 0.4 : viewScore;

  // 👍/👎: podobnost k ohodnoceným videím, opět jako přebytek nad průměrem (jinak by
  // „podobné“ bylo skoro všechno, co uživatel sleduje).
  let feedback = 0;
  let likedMatch = false;
  if (vec) {
    const base = ctx.mean ? dot(vec, ctx.mean) : null;
    const near = (other: number[]) => closeness(vec, other, base);
    const likedRel = Math.max(0, ...ctx.liked.map(near));
    if (likedRel > 0.7) {
      feedback += 0.12 * likedRel;
      likedMatch = true;
    }
    const dislikedRel = Math.max(0, ...ctx.disliked.map(near));
    if (dislikedRel > 0.8) feedback -= 0.35 * dislikedRel;
  }

  const score =
    WEIGHTS.interest * interest + WEIGHTS.channel * channel + WEIGHTS.fresh * fresh + WEIGHTS.quality * quality + feedback;

  const reasons: string[] = [];
  if (ch && channel >= 0.25) {
    reasons.push(
      ch.completion !== null && ch.completionSamples >= 2 && ch.completion >= 0.6
        ? `${ch.name ?? 'Kanál'}: dokoukáváš ${Math.round(ch.completion * 100)} %`
        : `Kanál, který často sleduješ`,
    );
  }
  if (bestTopic && interest >= 0.3) reasons.push(`Téma: ${bestTopic.label}${bestTopic.current ? ' (teď)' : ''}`);
  if (likedMatch) reasons.push('Podobné videu, které se ti líbilo');
  if (ageDays !== null && ageDays < 3) reasons.push('Nové');
  const learning = bestTopic !== null && interest >= 0.2 && bestTopic.learning === true;
  return { score, reasons: reasons.slice(0, 3), parts: { interest, channel, fresh, quality, feedback }, learning };
}

/** Výběr s pestrostí: max. `perChannel` videí jednoho kanálu, bez kopií od jiných kanálů. */
export function diversify<T extends { channel_id: string | null; embedding: number[] | null }>(
  sorted: T[],
  limit: number,
  perChannel = 2,
): T[] {
  const out: T[] = [];
  const counts = new Map<string, number>();
  for (const item of sorted) {
    if (out.length >= limit) break;
    const key = item.channel_id ?? '';
    if (key && (counts.get(key) ?? 0) >= perChannel) continue;
    // Stejné video nahrané jiným kanálem (u jednoho kanálu stačí limit perChannel).
    if (item.embedding && out.some((o) => o.channel_id !== item.channel_id && o.embedding && dot(o.embedding, item.embedding!) > 0.97)) continue;
    out.push(item);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return out;
}

/** Výchozí podíl vzdělávacích videí (aspoň každé třetí). */
export const DEFAULT_LEARN_SHARE = 1 / 3;

/**
 * Poměr ve feedu: po každých n položkách je aspoň ⌊share·n⌋ vzdělávacích a aspoň ⌊(1−share)·n⌋ ostatních
 * (pokud nějaké zbývají); jinak rozhoduje skóre. share 1 = jen vzdělávací, 0 = žádná vzdělávací.
 */
export function withLearningShare<T extends { learning: boolean }>(sorted: T[], share = DEFAULT_LEARN_SHARE): T[] {
  if (share >= 1) return sorted.filter((i) => i.learning);
  if (share <= 0) return sorted.filter((i) => !i.learning);
  const learn = sorted.filter((i) => i.learning);
  const rest = sorted.filter((i) => !i.learning);
  const position = new Map(sorted.map((item, i) => [item, i]));
  const out: T[] = [];
  let learned = 0;
  while (learn.length > 0 || rest.length > 0) {
    const n = out.length + 1;
    const needLearn = learned < Math.floor(share * n + 1e-9) && learn.length > 0;
    const needRest = out.length - learned < Math.floor((1 - share) * n + 1e-9) && rest.length > 0;
    const better = rest.length === 0 || (learn.length > 0 && position.get(learn[0]!)! < position.get(rest[0]!)!);
    const takeLearn = needLearn || (!needRest && better);
    const next = takeLearn ? learn.shift()! : rest.shift()!;
    out.push(next);
    if (next.learning) learned++;
  }
  return out;
}
