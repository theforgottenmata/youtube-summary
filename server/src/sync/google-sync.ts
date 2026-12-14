import type { AutoAnalysisPolicy } from '../live/auto-policy.ts';
import type { GoogleConnectionRow, PortabilityJobRow, Repository } from '../db/repository.ts';
import { GoogleOAuth, OAuthError, YOUTUBE_ACTIVITY_RESOURCE, YOUTUBE_ACTIVITY_SCOPE } from '../google/oauth.ts';
import { extractActivityItems, PortabilityClient, PortabilityError } from '../google/portability.ts';
import type { TokenCipher } from '../google/token-crypto.ts';
import { parseTakeoutWatchHistory } from '../history/takeout.ts';
import type { ImportService } from '../import/import-service.ts';

const HOUR = 3_600_000;
/**
 * Výchozí rozestup exportů. Dokumentace Data Portability API u časově omezeného přístupu
 * jen říká „víc exportů během 30 dní“, limit neuvádí; když Google častější export odmítne
 * (RESOURCE_EXHAUSTED / 429), další pokus až za LIMITED_RETRY_MS.
 */
export const DEFAULT_EXPORT_INTERVAL_HOURS = 3;
const LIMITED_RETRY_MS = 24 * HOUR;
const RETRY_AFTER_ERROR_MS = 1 * HOUR;

export interface GoogleSyncOptions {
  repository: Repository;
  service: ImportService;
  oauth: GoogleOAuth;
  portability: PortabilityClient;
  cipher: TokenCipher;
  /** Max. automatických analýz za posledních 24 hodin. 0 = automatická analýza vypnutá. */
  dailyLimit: number;
  /** Které video stojí za automatickou analýzu (jen témata učení); bez něj všechna. */
  policy?: AutoAnalysisPolicy | null;
  /** Po importu nové historie (např. dopočítat embeddingy názvů). */
  onHistoryImported?: () => void;
  /** Rozestup exportů v hodinách (SYNC_EXPORT_HOURS); výchozí DEFAULT_EXPORT_INTERVAL_HOURS. */
  exportIntervalHours?: number;
  now?: () => Date;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface SyncOutcome {
  /** Co se v tomto kroku stalo (pro log a UI). */
  action: 'not_connected' | 'needs_reconnect' | 'idle' | 'export_started' | 'export_pending' | 'imported' | 'error';
  imported?: { eventsCreated: number; videosNew: number };
  autoStarted: number;
  error?: string;
}

export class SyncError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * Propojení s účtem Google: přes Data Portability API každé ~3 h (nastavitelné) stáhne novou aktivitu
 * na YouTube, uloží ji jako historii a nově zhlédnutá videa (od okamžiku připojení)
 * automaticky analyzuje do denního limitu. Starou historii nikdy automaticky neanalyzuje.
 */
export class GoogleSyncService {
  readonly #repo: Repository;
  readonly #service: ImportService;
  readonly #oauth: GoogleOAuth;
  readonly #portability: PortabilityClient;
  readonly #cipher: TokenCipher;
  readonly #now: () => Date;
  readonly #log: (message: string, details?: Record<string, unknown>) => void;
  readonly dailyLimit: number;
  readonly #policy: AutoAnalysisPolicy | null;
  readonly #onHistoryImported: () => void;
  readonly #exportIntervalMs: number;
  /** Jedna synchronizace na uživatele naráz (plánovač a tlačítko se nesmí překrývat). */
  readonly #running = new Map<string, Promise<SyncOutcome>>();

  constructor(options: GoogleSyncOptions) {
    this.#repo = options.repository;
    this.#service = options.service;
    this.#oauth = options.oauth;
    this.#portability = options.portability;
    this.#cipher = options.cipher;
    this.dailyLimit = Math.max(0, Math.floor(options.dailyLimit));
    this.#exportIntervalMs = Math.max(1, options.exportIntervalHours ?? DEFAULT_EXPORT_INTERVAL_HOURS) * HOUR;
    this.#policy = options.policy ?? null;
    this.#now = options.now ?? (() => new Date());
    this.#log = options.log ?? (() => {});
    this.#onHistoryImported = options.onHistoryImported ?? (() => {});
  }

  authorizationUrl(): string {
    return this.#oauth.createAuthorizationUrl(this.#now().getTime());
  }

  /** Dokončí přihlášení (návrat z Google) a uloží zašifrované tokeny. */
  async completeConnection(userId: string, code: string, state: string): Promise<void> {
    let tokens;
    try {
      tokens = await this.#oauth.exchangeCode(code, state, this.#now().getTime());
    } catch (error) {
      if (error instanceof OAuthError) throw new SyncError(error.code, error.message);
      throw error;
    }
    if (!tokens.refreshToken) {
      throw new SyncError(
        'NO_REFRESH_TOKEN',
        'Google nevrátil dlouhodobý přístup. Odeber aplikaci v nastavení účtu Google (Zabezpečení → Aplikace třetích stran) a připoj se znovu.',
      );
    }
    if (tokens.scope && !tokens.scope.split(' ').includes(YOUTUBE_ACTIVITY_SCOPE)) {
      throw new SyncError('SCOPE_DENIED', 'Při souhlasu nebyl povolen přístup k aktivitě na YouTube. Připoj se znovu a přístup povol.');
    }
    await this.#repo.saveGoogleConnection(
      userId,
      {
        refreshTokenEnc: this.#cipher.encrypt(tokens.refreshToken),
        accessTokenEnc: this.#cipher.encrypt(tokens.accessToken),
        expiresAt: tokens.expiresAt,
        scope: tokens.scope,
      },
      this.#now(),
    );
    this.#log('Účet Google připojen', { userId });
  }

  async disconnect(userId: string): Promise<void> {
    const connection = await this.#repo.getGoogleConnection(userId);
    if (!connection) return;
    const token = connection.refresh_token_enc ? this.#safeDecrypt(connection.refresh_token_enc) : null;
    if (token) await this.#oauth.revoke(token);
    await this.#repo.deleteGoogleConnection(userId);
    this.#log('Účet Google odpojen', { userId });
  }

  async status(userId: string) {
    const [connection, jobs, autoRuns] = await Promise.all([
      this.#repo.getGoogleConnection(userId),
      this.#repo.listPortabilityJobs(userId, 5),
      this.#repo.countAutoRunsSince(new Date(this.#now().getTime() - 24 * HOUR)),
    ]);
    return { connection, jobs, autoRunsLast24h: autoRuns, running: this.#running.has(userId) };
  }

  /** Projde všechna připojení (volá plánovač). Chyby jednotlivých účtů se jen zalogují. */
  async tick(): Promise<void> {
    for (const connection of await this.#repo.listGoogleConnections()) {
      try {
        const outcome = await this.sync(connection.user_id);
        if (outcome.action !== 'idle' && outcome.action !== 'export_pending') {
          this.#log('Synchronizace', { userId: connection.user_id, ...outcome });
        }
      } catch (error) {
        this.#log('Synchronizace selhala', { userId: connection.user_id, error: String(error) });
      }
    }
  }

  /** Jeden krok synchronizace. `force` spustí export hned, pokud to Google dovolí. */
  sync(userId: string, options: { force?: boolean } = {}): Promise<SyncOutcome> {
    const existing = this.#running.get(userId);
    if (existing) return existing;
    const task = this.#sync(userId, options.force ?? false).finally(() => this.#running.delete(userId));
    this.#running.set(userId, task);
    return task;
  }

  async #sync(userId: string, force: boolean): Promise<SyncOutcome> {
    const connection = await this.#repo.getGoogleConnection(userId);
    if (!connection) return { action: 'not_connected', autoStarted: 0 };
    if (connection.status !== 'connected') return { action: 'needs_reconnect', autoStarted: 0 };

    const now = this.#now();
    const job = await this.#repo.findActivePortabilityJob(userId);
    let outcome: SyncOutcome;
    try {
      if (job) {
        outcome = await this.#pollJob(connection, job);
      } else if (force || !connection.next_sync_at || connection.next_sync_at <= now) {
        outcome = await this.#startExport(connection);
      } else {
        outcome = { action: 'idle', autoStarted: 0 };
      }
    } catch (error) {
      outcome = await this.#handleError(connection, job, error);
    }

    // Analýza běží i bez nového exportu: doběhne to, co minule zablokoval denní limit.
    const fresh = await this.#repo.getGoogleConnection(userId);
    if (fresh) outcome.autoStarted = await this.#autoAnalyze(fresh);
    return outcome;
  }

  async #startExport(connection: GoogleConnectionRow): Promise<SyncOutcome> {
    const accessToken = await this.#accessToken(connection);
    const startTime = connection.last_export_time;
    const archive = await this.#portability.initiate(accessToken, [YOUTUBE_ACTIVITY_RESOURCE], startTime);
    await this.#repo.createPortabilityJob(connection.user_id, archive.archiveJobId, startTime);
    await this.#repo.updateGoogleConnection(connection.user_id, {
      access_type: archive.accessType,
      next_sync_at: new Date(this.#now().getTime() + this.#exportIntervalMs),
      last_error: null,
    });
    return { action: 'export_started', autoStarted: 0 };
  }

  async #pollJob(connection: GoogleConnectionRow, job: PortabilityJobRow): Promise<SyncOutcome> {
    const accessToken = await this.#accessToken(connection);
    const status = await this.#portability.state(accessToken, job.archive_job_id);

    if (status.state === 'FAILED' || status.state === 'CANCELLED') {
      const message = `Export na straně Google skončil stavem ${status.state}.`;
      await this.#repo.finishPortabilityJob(job.id, { state: status.state, error: message });
      await this.#repo.updateGoogleConnection(connection.user_id, {
        last_error: message,
        next_sync_at: new Date(this.#now().getTime() + RETRY_AFTER_ERROR_MS),
      });
      return { action: 'error', autoStarted: 0, error: message };
    }
    if (status.state !== 'COMPLETE') return { action: 'export_pending', autoStarted: 0 };

    const items: unknown[] = [];
    for (const url of status.urls) items.push(...extractActivityItems(await this.#portability.download(url)));
    const parsed = parseTakeoutWatchHistory(items);

    let imported = { eventsCreated: 0, videosNew: 0 };
    let historyImportId: string | null = null;
    if (parsed.entries.length > 0) {
      const row = await this.#repo.importWatchHistory(
        connection.user_id,
        `Google Data Portability ${status.exportTime ?? ''}`.trim(),
        parsed,
        'portability',
      );
      historyImportId = row.id;
      this.#onHistoryImported();
      imported = { eventsCreated: row.events_created, videosNew: row.videos_new };
    }
    await this.#repo.finishPortabilityJob(job.id, {
      state: 'COMPLETE',
      exportTime: status.exportTime,
      historyImportId,
    });

    const oneTime = connection.access_type === 'ACCESS_TYPE_ONE_TIME';
    await this.#repo.updateGoogleConnection(connection.user_id, {
      ...(status.exportTime ? { last_export_time: new Date(status.exportTime) } : {}),
      last_sync_at: this.#now(),
      // Jednorázový přístup po prvním exportu zaniká: pro průběžnou synchronizaci je potřeba
      // při souhlasu zvolit časově omezený přístup (30 nebo 180 dní).
      ...(oneTime
        ? {
            status: 'needs_reconnect' as const,
            last_error:
              'Při souhlasu byl zvolen jednorázový přístup. Historie se načetla, ale pro průběžnou synchronizaci se připoj znovu a zvol přístup na 30 nebo 180 dní.',
          }
        : { last_error: null }),
    });
    return { action: 'imported', imported, autoStarted: 0 };
  }

  async #handleError(connection: GoogleConnectionRow, job: PortabilityJobRow | null, error: unknown): Promise<SyncOutcome> {
    const reconnect =
      (error instanceof OAuthError && error.code === 'RECONNECT_REQUIRED') ||
      (error instanceof PortabilityError && (error.httpStatus === 401 || error.code === 'UNAUTHENTICATED'));
    const message = reconnect
      ? 'Přístup k účtu Google vypršel nebo byl odvolán. Připoj se znovu.'
      : error instanceof Error
        ? error.message
        : String(error);
    // Export za posledních 24 h už proběhl (nebo jiné omezení počtu) → zkusit až za 24 h.
    const limited = error instanceof PortabilityError && (error.code === 'RESOURCE_EXHAUSTED' || error.httpStatus === 429);

    if (job && reconnect) await this.#repo.finishPortabilityJob(job.id, { state: 'FAILED', error: message });
    await this.#repo.updateGoogleConnection(connection.user_id, {
      last_error: message.slice(0, 1000),
      ...(reconnect ? { status: 'needs_reconnect' as const } : {}),
      next_sync_at: new Date(this.#now().getTime() + (limited ? LIMITED_RETRY_MS : RETRY_AFTER_ERROR_MS)),
    });
    return { action: reconnect ? 'needs_reconnect' : 'error', autoStarted: 0, error: message };
  }

  async #autoAnalyze(connection: GoogleConnectionRow): Promise<number> {
    if (this.dailyLimit === 0 || !this.#service.analyzerConfigured) return 0;
    const used = await this.#repo.countAutoRunsSince(new Date(this.#now().getTime() - 24 * HOUR));
    const free = this.dailyLimit - used;
    if (free <= 0) return 0;
    // Víc kandidátů, protože zábavná videa se přeskočí (analýza jen u témat učení).
    const candidates = await this.#repo.listAutoAnalysisCandidates(connection.user_id, connection.analyze_from, free * 10);
    let started = 0;
    for (const { video_id } of candidates) {
      if (started >= free) break;
      if (this.#policy) {
        const video = await this.#repo.findVideo(video_id);
        if (!video || !(await this.#policy.learningTopic(connection.user_id, video)).learning) continue;
      }
      const result = await this.#service.analyze(connection.user_id, video_id, { trigger: 'auto' });
      if (result.outcome === 'started') started++;
    }
    return started;
  }

  async #accessToken(connection: GoogleConnectionRow): Promise<string> {
    const now = this.#now().getTime();
    if (connection.access_token_enc && connection.access_token_expires_at && connection.access_token_expires_at.getTime() > now + 60_000) {
      const token = this.#safeDecrypt(connection.access_token_enc);
      if (token) return token;
    }
    const refreshToken = connection.refresh_token_enc ? this.#safeDecrypt(connection.refresh_token_enc) : null;
    if (!refreshToken) throw new OAuthError('RECONNECT_REQUIRED', 'Chybí refresh token.');
    const tokens = await this.#oauth.refresh(refreshToken, now);
    await this.#repo.updateGoogleConnection(connection.user_id, {
      access_token_enc: this.#cipher.encrypt(tokens.accessToken),
      access_token_expires_at: tokens.expiresAt,
      ...(tokens.refreshToken ? { refresh_token_enc: this.#cipher.encrypt(tokens.refreshToken) } : {}),
    });
    return tokens.accessToken;
  }

  /** Token zašifrovaný jiným klíčem (např. smazaný soubor s klíčem) = nutné nové připojení. */
  #safeDecrypt(value: string): string | null {
    try {
      return this.#cipher.decrypt(value);
    } catch {
      return null;
    }
  }
}
