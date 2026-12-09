import { z } from 'zod';
import { canonicalVideoUrl, parseYouTubeId } from '../domain/youtube.ts';
import type { Repository, RunRow, VideoRow } from '../db/repository.ts';
import { ImportError, type ImportService } from '../import/import-service.ts';
import { AutoAnalysisPolicy, type SkipReason } from './auto-policy.ts';

const HOUR = 3_600_000;

const LiveWatchSchema = z.object({
  url: z.string().min(1).max(500),
  title: z.string().trim().max(500).nullish(),
  channelName: z.string().trim().max(300).nullish(),
  channelUrl: z.string().trim().max(500).nullish(),
  /** Kdy sledování začalo (podle prohlížeče). */
  watchedAt: z.iso.datetime({ offset: true }).nullish(),
});

const ProgressSchema = z.object({
  url: z.string().min(1).max(500),
  watchedSeconds: z.number().min(0).max(24 * 3600),
  durationSeconds: z.number().positive().max(48 * 3600).nullish(),
});

export type LiveAnalysis =
  /** Analýza právě začala. */
  | 'started'
  /** Analýza se spustí, až uživatel uvidí dost videa (polovinu nebo 10 minut). */
  | 'waiting'
  /** Video se automaticky neanalyzuje (zábava, Shorts, příliš dlouhé); ručně jde vždy. */
  | 'skipped'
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
  /** Proč se čeká nebo přeskakuje. */
  reason?: SkipReason | null;
  /** Nejbližší téma z Přehledu (podle něj se rozhodlo o učení). */
  topic?: string | null;
  autoRunsLast24h: number;
  dailyLimit: number;
}

/**
 * Živé hlášení z rozšíření prohlížeče: „uživatel právě sleduje toto video“. Video se uloží
 * do knihovny a historie. Analýza stojí kredity, proto se spustí až z hlášení průběhu, když
 * uživatel video opravdu sleduje (polovina nebo 10 minut) a patří k tématu, které je pro něj učení.
 * Sdílí denní limit s automatickou analýzou po synchronizaci historie.
 */
export class LiveWatchService {
  readonly #repo: Repository;
  readonly #service: ImportService;
  readonly #now: () => Date;
  readonly #policy: AutoAnalysisPolicy;
  readonly dailyLimit: number;

  constructor(options: {
    repository: Repository;
    service: ImportService;
    dailyLimit: number;
    policy?: AutoAnalysisPolicy;
    now?: () => Date;
  }) {
    this.#repo = options.repository;
    this.#service = options.service;
    this.#policy = options.policy ?? new AutoAnalysisPolicy();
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

    const gate = await this.#gate(userId, video);
    if (gate.result) return { ...gate.result, eventCreated };
    return { ...gate.base, eventCreated, run: null, analysis: 'waiting', reason: 'not_watched_enough' };
  }

  /** Hlášení průběhu sledování: když už uživatel viděl dost, spustí analýzu. */
  async progress(userId: string, body: unknown): Promise<LiveWatchResult | null> {
    const parsed = ProgressSchema.safeParse(body);
    if (!parsed.success) throw new ImportError('INVALID_PROGRESS', 'Neplatné hlášení průběhu.');
    const youtubeId = parseYouTubeId(parsed.data.url);
    if (!youtubeId) throw new ImportError('INVALID_URL', 'Odkaz nevypadá jako YouTube video.');
    const video = await this.#repo.findVideoByYoutubeId(youtubeId);
    if (!video) return null;
    const gate = await this.#gate(userId, video);
    if (gate.result) return { ...gate.result, eventCreated: false };
    const skip = this.#policy.watchCheck({ watchedSeconds: parsed.data.watchedSeconds, durationSeconds: parsed.data.durationSeconds ?? null });
    if (skip === 'not_watched_enough') return { ...gate.base, eventCreated: false, run: null, analysis: 'waiting', reason: skip };
    if (skip) return { ...gate.base, eventCreated: false, run: null, analysis: 'skipped', reason: skip };
    const result = await this.#service.analyze(userId, video.id, { trigger: 'live' });
    const analysis: LiveAnalysis = result.outcome === 'started' ? 'started' : result.outcome;
    return { ...gate.base, eventCreated: false, run: result.run, analysis, autoRunsLast24h: await this.#used() };
  }

  #used(): Promise<number> {
    return this.#repo.countAutoRunsSince(new Date(this.#now().getTime() - 24 * HOUR));
  }

  /** Společné podmínky: konfigurace, hotová analýza, limit, téma učení. result = konečná odpověď. */
  async #gate(userId: string, video: VideoRow) {
    const base = { video, dailyLimit: this.dailyLimit, topic: null as string | null, autoRunsLast24h: 0 };
    const done = (analysis: LiveAnalysis, extra: Partial<LiveWatchResult> = {}) => ({
      base,
      result: { ...base, run: null, analysis, ...extra } as Omit<LiveWatchResult, 'eventCreated'>,
    });
    base.autoRunsLast24h = await this.#used();
    if (!this.#service.analyzerConfigured) return done('not_configured');
    // Hotová nebo běžící analýza nic nestojí, takže ji vrátíme i za limitem.
    const existing = await this.#service.existingAnalysis(video.id);
    if (existing) return done(existing.outcome, { run: existing.run });
    if (this.dailyLimit === 0) return done('disabled');
    if (base.autoRunsLast24h >= this.dailyLimit) return done('limit_reached');
    const { learning, topic } = await this.#policy.learningTopic(userId, video);
    base.topic = topic;
    if (!learning) return done('skipped', { reason: 'not_learning', topic });
    return { base, result: null };
  }
}
