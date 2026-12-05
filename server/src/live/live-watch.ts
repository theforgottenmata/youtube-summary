import { z } from 'zod';
import { canonicalVideoUrl, parseYouTubeId } from '../domain/youtube.ts';
import type { Repository, RunRow, VideoRow } from '../db/repository.ts';
import { ImportError, type ImportService } from '../import/import-service.ts';

const HOUR = 3_600_000;

const LiveWatchSchema = z.object({
  url: z.string().min(1).max(500),
  title: z.string().trim().max(500).nullish(),
  channelName: z.string().trim().max(300).nullish(),
  channelUrl: z.string().trim().max(500).nullish(),
  /** Kdy sledování začalo (podle prohlížeče). */
  watchedAt: z.iso.datetime({ offset: true }).nullish(),
});

export type LiveAnalysis =
  /** Analýza právě začala. */
  | 'started'
  /** Video už analýzu má (nebo právě běží), nic dalšího nestojí. */
  | 'reused'
  | 'in_progress'
  /** Denní limit automatických analýz je vyčerpaný. */
  | 'limit_reached'
  /** AUTO_ANALYZE_DAILY_LIMIT=0. */
  | 'disabled'
  /** Chybí GEMINI_API_KEY. */
  | 'not_configured';

export interface LiveWatchResult {
  video: VideoRow;
  run: RunRow | null;
  eventCreated: boolean;
  analysis: LiveAnalysis;
  autoRunsLast24h: number;
  dailyLimit: number;
}

/**
 * Živé hlášení z rozšíření prohlížeče: „uživatel právě sleduje toto video“. Video se uloží
 * do knihovny a historie a analýza se spustí hned, aby byla hotová do konce sledování.
 * Sdílí denní limit s automatickou analýzou po synchronizaci historie.
 */
export class LiveWatchService {
  readonly #repo: Repository;
  readonly #service: ImportService;
  readonly #now: () => Date;
  readonly dailyLimit: number;

  constructor(options: { repository: Repository; service: ImportService; dailyLimit: number; now?: () => Date }) {
    this.#repo = options.repository;
    this.#service = options.service;
    this.dailyLimit = Math.max(0, Math.floor(options.dailyLimit));
    this.#now = options.now ?? (() => new Date());
  }

  async report(userId: string, body: unknown): Promise<LiveWatchResult> {
    const parsed = LiveWatchSchema.safeParse(body);
    if (!parsed.success) throw new ImportError('INVALID_LIVE_WATCH', 'Neplatné hlášení zhlédnutí.');
    const youtubeId = parseYouTubeId(parsed.data.url);
    if (!youtubeId) throw new ImportError('INVALID_URL', 'Odkaz nevypadá jako YouTube video.');

    const now = this.#now();
    let watchedAt = parsed.data.watchedAt ? new Date(parsed.data.watchedAt) : now;
    // Čas z prohlížeče jen v rozumném rozsahu (posunuté hodiny, staré hlášení).
    if (watchedAt.getTime() > now.getTime() + 5 * 60_000 || watchedAt.getTime() < now.getTime() - 24 * HOUR) {
      watchedAt = now;
    }

    const { video, eventCreated } = await this.#repo.recordLiveWatch(userId, youtubeId, canonicalVideoUrl(youtubeId), {
      title: parsed.data.title || null,
      channelName: parsed.data.channelName || null,
      channelUrl: parsed.data.channelUrl?.startsWith('https://www.youtube.com/') ? parsed.data.channelUrl : null,
      watchedAt,
    });

    const used = () => this.#repo.countAutoRunsSince(new Date(now.getTime() - 24 * HOUR));
    const base = { video, eventCreated, dailyLimit: this.dailyLimit };

    if (!this.#service.analyzerConfigured) {
      return { ...base, run: null, analysis: 'not_configured', autoRunsLast24h: await used() };
    }
    // Hotová nebo běžící analýza nic nestojí, takže ji vrátíme i za limitem.
    const existing = await this.#service.existingAnalysis(video.id);
    if (existing) {
      return { ...base, run: existing.run, analysis: existing.outcome, autoRunsLast24h: await used() };
    }
    if (this.dailyLimit === 0) return { ...base, run: null, analysis: 'disabled', autoRunsLast24h: await used() };
    const count = await used();
    if (count >= this.dailyLimit) return { ...base, run: null, analysis: 'limit_reached', autoRunsLast24h: count };

    const result = await this.#service.analyze(userId, video.id, { trigger: 'live' });
    const analysis: LiveAnalysis = result.outcome === 'started' ? 'started' : result.outcome;
    return { ...base, run: result.run, analysis, autoRunsLast24h: await used() };
  }
}
