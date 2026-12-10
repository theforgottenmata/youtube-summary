import type { DiscoverRepository } from './discover-repository.ts';
import { YouTubeApiError, type YouTubeClient } from './youtube.ts';

/** Kategorie YouTube (videoCategories, region US); nové ID se jen vynechá. */
const CATEGORIES: Record<string, string> = {
  '1': 'Film a animace',
  '2': 'Auta a doprava',
  '10': 'Hudba',
  '15': 'Zvířata',
  '17': 'Sport',
  '19': 'Cestování a události',
  '20': 'Hry',
  '22': 'Lidé a blogy',
  '23': 'Komedie',
  '24': 'Zábava',
  '25': 'Zprávy a politika',
  '26': 'Návody a styl',
  '27': 'Vzdělávání',
  '28': 'Věda a technika',
  '29': 'Neziskové organizace a aktivismus',
};

const DESCRIPTION_CHARS = 400;
const TAG_LIMIT = 12;
const BATCH = 50;

/** Řádky popisu, které o obsahu videa nic neříkají (odkazy, sítě, sponzoři, výzvy k odběru). */
const NOISE =
  /(instagram|tiktok|facebook|twitter|discord|patreon|twitch\.tv|merch|e-?shop|sponzor|sponsor|affiliate|promo ?k[oó]d|use code|discount|sleva|kód|subscribe|odeb[ií]r|odběr|sleduj (mě|nás)|follow (me|us)|business|kontakt|contact|booking|©|all rights reserved|music by|hudba:|song:|track:|equipment|gear i use|camera|mikrofon|microphone)/i;
const URL = /\b(?:https?:\/\/|www\.)\S+/gi;
const EMAIL = /\S+@\S+\.\S+/g;
const TIMESTAMP = /^\s*\(?\d{1,2}:\d{2}(?::\d{2})?\)?/;

/**
 * Začátek popisu bez odkazů, hashtagů, kapitol a reklamních řádků. Matematické a měnové
 * znaky zůstávají („9b+“, „$25“), emoji a ostatní symboly ne.
 */
export function cleanDescription(text: string | null | undefined, limit = DESCRIPTION_CHARS): string {
  if (!text) return '';
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (TIMESTAMP.test(raw)) continue;
    if (NOISE.test(raw)) continue;
    const line = raw.replace(URL, ' ').replace(EMAIL, ' ').replace(/#[\p{L}\p{N}_]+/gu, ' ').replace(/[^\p{L}\p{N}\p{P}\p{Zs}\p{Sm}\p{Sc}]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (line.length < 3 || !/\p{L}{2}/u.test(line)) continue;
    lines.push(line);
    if (lines.join(' ').length >= limit) break;
  }
  const joined = lines.join(' ');
  if (joined.length <= limit) return joined;
  const cut = joined.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return (space > limit * 0.6 ? cut.slice(0, space) : cut).trim();
}

/** Text přidaný k názvu a kanálu při výpočtu embeddingu videa. Prázdný → null. */
export function detailsSummary(details: { categoryId: string | null; tags: string[]; description: string | null }): string | null {
  const parts: string[] = [];
  const category = details.categoryId ? CATEGORIES[details.categoryId] : undefined;
  if (category) parts.push(`Kategorie: ${category}`);
  const tags = [...new Set(details.tags.map((t) => t.trim()).filter((t) => t.length > 1 && t.length <= 40))].slice(0, TAG_LIMIT);
  if (tags.length > 0) parts.push(`Štítky: ${tags.join(', ')}`);
  const description = cleanDescription(details.description);
  if (description) parts.push(`Popis: ${description}`);
  return parts.length > 0 ? parts.join('\n') : null;
}

/**
 * Doplňuje popis, štítky a kategorii videí z knihovny (videos.list: 1 jednotka kvóty za 50 videí).
 * Video, které už na YouTube není, se označí jako nedostupné a znovu se nezkouší.
 */
export class VideoDetailsFetcher {
  readonly #repo: DiscoverRepository;
  readonly #youtube: YouTubeClient;
  readonly #log: (message: string, details?: Record<string, unknown>) => void;
  readonly #maxCalls: number;

  constructor(options: {
    discover: DiscoverRepository;
    youtube: YouTubeClient;
    /** Nejvýš tolik volání (po 50 videích) za jeden běh. */
    maxCalls?: number;
    log?: (message: string, details?: Record<string, unknown>) => void;
  }) {
    this.#repo = options.discover;
    this.#youtube = options.youtube;
    this.#maxCalls = options.maxCalls ?? 300;
    this.#log = options.log ?? (() => {});
  }

  /** Vrací počet videí, ke kterým se detail stáhl (nebo zjistilo, že video není dostupné). */
  async runOnce(): Promise<number> {
    let total = 0;
    for (let call = 0; call < this.#maxCalls; call++) {
      const batch = await this.#repo.listVideosNeedingDetails(BATCH);
      if (batch.length === 0) break;
      let found;
      try {
        found = await this.#youtube.videos(batch.map((b) => b.youtube_id));
      } catch (error) {
        if (error instanceof YouTubeApiError) {
          this.#log('Detaily videí se nepodařilo stáhnout', { error: error.message });
          break;
        }
        throw error;
      }
      const byId = new Map(found.map((v) => [v.youtubeId, v]));
      await this.#save(
        batch.map((b) => {
          const v = byId.get(b.youtube_id);
          if (!v) return { videoId: b.video_id, available: false, categoryId: null, tags: [], description: null, summary: null };
          const tags = v.tags ?? [];
          return {
            videoId: b.video_id,
            available: true,
            categoryId: v.categoryId ?? null,
            tags,
            description: v.description,
            summary: detailsSummary({ categoryId: v.categoryId ?? null, tags, description: v.description }),
            // 0 = YouTube délku neuvedl (přenos, premiéra); null by vedlo k opakovanému stahování.
            durationS: v.durationS ?? 0,
            publishedAt: v.publishedAt,
            viewCount: v.viewCount,
          };
        }),
      );
      total += batch.length;
      if (batch.length < BATCH) break;
    }
    if (total > 0) this.#log('Doplněny detaily videí', { videos: total });
    return total;
  }

  /**
   * Uloží dávku; když neprojde (nečekaný znak v popisu apod.), ukládá po jednom a video,
   * které neprojde ani samo, uloží bez popisu. Fronta se tak nikdy nezasekne na jedné dávce.
   */
  async #save(items: Parameters<DiscoverRepository['saveVideoDetails']>[0]): Promise<void> {
    try {
      await this.#repo.saveVideoDetails(items);
      return;
    } catch (error) {
      this.#log('Dávku detailů nešlo uložit, ukládám po jednom', { error: error instanceof Error ? error.message : String(error) });
    }
    for (const item of items) {
      try {
        await this.#repo.saveVideoDetails([item]);
      } catch {
        await this.#repo.saveVideoDetails([{ ...item, tags: [], description: null, summary: null }]);
      }
    }
  }
}
