import { Auth, clearedCookie, clientAddress, isRemote, sessionCookie, sessionToken, viaHttps } from './auth.ts';
import type { PGlite } from '@electric-sql/pglite';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { thumbnailUrl, timestampUrl } from '../domain/youtube.ts';
import { videoTokenCount } from '../gemini/response.ts';
import type {
  EffectiveSegmentRow,
  HistoryImportRow,
  LibraryFilter,
  Repository,
  RunRow,
  VideoRow,
} from '../db/repository.ts';
import { parseTakeoutText, TakeoutFormatError } from '../history/takeout.ts';
import { ImportError, type ImportService } from '../import/import-service.ts';
import { SyncError, type GoogleSyncService } from '../sync/google-sync.ts';
import type { LiveWatchService } from '../live/live-watch.ts';
import { SearchService } from '../search/search-service.ts';
import { DiscoverError, type DiscoverService } from '../discover/discover-service.ts';
import { AskError, type AskService } from '../ask/ask-service.ts';
import { OverviewError, type OverviewService } from '../overview/overview-service.ts';
import { LearnError, type LearnService } from '../learn/learn-service.ts';
import type { TakeawayService } from '../takeaways/takeaway-service.ts';
import { PreviewError, type PreviewService } from '../takeaways/preview-service.ts';
import { usageReport, type Prices } from '../usage/usage-report.ts';
import { PersonalError, type PersonalService } from '../personal/personal-service.ts';
import type { GeminiBudget } from '../usage/budget.ts';
import type { ActivityLog } from '../usage/activity.ts';
import { FeedError, type FeedService } from '../feed/feed-service.ts';
import type { AskRow, NoteRow } from '../db/repository.ts';

export interface AppOptions {
  service: ImportService;
  repository: Repository;
  /** Připojení účtu Google; `null`, když chybí OAuth klient v konfiguraci. */
  sync?: GoogleSyncService | null;
  /** Hledání (fulltext + volitelně podle významu). Výchozí: jen fulltext. */
  search?: SearchService | null;
  /** Objevuj: profil zájmů a doporučení nových videí. */
  discover?: DiscoverService | null;
  /** Doporučený feed a „najdi mi video“. */
  feed?: FeedService | null;
  /** Dlouhodobý přehled a znalostní karty. */
  overview?: OverviewService | null;
  /** Otázky nad knihovnou. */
  ask?: AskService | null;
  /** Po importu historie (např. dopočítat embeddingy názvů). */
  onHistoryImported?: () => void;
  /** Živé hlášení sledování z rozšíření prohlížeče. */
  live?: LiveWatchService | null;
  /** Učební smyčka: opakování a „vyzkoušej“. */
  learn?: LearnService | null;
  /** Levný přínos z popisu u zhlédnutých videí. */
  takeaways?: TakeawayService | null;
  /** Náhled před puštěním (z řeči videa, na kliknutí). */
  previews?: PreviewService | null;
  /** Denní rozpočet na model (stav do přehledu útraty). */
  budget?: GeminiBudget | null;
  /** Záznam vlastního používání (lokálně); bez něj se nic nezaznamenává. */
  activity?: ActivityLog | null;
  /** Oblíbená videa a vlastní poznámky. */
  personal?: PersonalService | null;
  /** Databáze pro přehled útraty (bez ní endpoint /api/usage není). */
  db?: PGlite | null;
  /** Ceny za milion tokenů (z prostředí); null = útrata jen v tokenech. */
  prices?: Prices | null;
  /** Prototyp má jednoho lokálního uživatele; s přihlášením se ID vezme ze session. */
  userId: string;
  model: string | null;
  /** Složka se sestaveným Angular klientem; pokud existuje, server ji obsluhuje. */
  staticDir?: string | null;
  /** Přihlášení heslem (`APP_PASSWORD`); `null` = jen tento počítač, požadavky zvenku se odmítnou. */
  auth?: Auth | null;
}

const MAX_BODY_BYTES = 64 * 1024;
/** Zpomalení po špatném hesle (k omezení pokusů na adresu). */
const LOGIN_FAILURE_DELAY_MS = 400;
/** Export historie za roky sledování může mít desítky MB. */
const MAX_HISTORY_BYTES = 200 * 1024 * 1024;
const UUID = '[0-9a-f-]{36}';

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { location, 'cache-control': 'no-store' });
  res.end();
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(payload);
}

async function readText(req: IncomingMessage, maxBytes: number): Promise<string> {
  const type = req.headers['content-type'] ?? '';
  if (!type.startsWith('application/json')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Očekáván JSON.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new HttpError(413, 'BODY_TOO_LARGE', 'Tělo požadavku je příliš velké.');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const text = await readText(req, MAX_BODY_BYTES);
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Tělo požadavku není platný JSON.');
  }
}

// --- převod řádků DB na odpovědi API ------------------------------------------

function runDto(run: RunRow) {
  return {
    id: run.id,
    status: run.status,
    provider: run.provider,
    model: run.model,
    modelVersion: run.model_version,
    promptVersion: run.prompt_version,
    responseShape: run.response_shape,
    providerState: run.provider_state,
    createdAt: run.created_at,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    durationMs: run.duration_ms,
    usage: run.usage_metadata
      ? {
          totalTokens: run.usage_metadata.totalTokenCount ?? null,
          promptTokens: run.usage_metadata.promptTokenCount ?? null,
          outputTokens: run.usage_metadata.candidatesTokenCount ?? null,
          videoTokens: videoTokenCount(run.usage_metadata),
          raw: run.usage_metadata,
        }
      : null,
    error: run.error_code ? { code: run.error_code, message: run.error_message } : null,
    validationIssues: run.validation_issues ?? [],
  };
}

function videoDto(video: VideoRow) {
  return {
    id: video.id,
    youtubeId: video.youtube_id,
    url: video.source_url,
    title: video.title,
    channelName: video.channel_name,
    channelUrl: video.channel_url,
    thumbnailUrl: video.thumbnail_url ?? thumbnailUrl(video.youtube_id),
    currentAnalysisRunId: video.current_analysis_run_id,
    createdAt: video.created_at,
  };
}

function segmentDto(youtubeId: string, s: EffectiveSegmentRow) {
  return {
    id: s.id,
    position: s.position,
    startS: s.start_s,
    endS: s.end_s,
    topic: s.topic,
    insight: s.insight,
    visualEvidence: s.visual_evidence,
    url: timestampUrl(youtubeId, s.start_s),
    corrected: s.corrected,
    correctedAt: s.corrected_at,
    original: s.corrected
      ? {
          startS: s.model_start_s,
          endS: s.model_end_s,
          topic: s.model_topic,
          insight: s.model_insight,
          visualEvidence: s.model_visual_evidence,
        }
      : null,
  };
}

function noteDto(youtubeId: string, note: NoteRow) {
  const timed = (items: Array<{ text: string; start_s: number | null }>) =>
    items.map((i) => ({ text: i.text, startS: i.start_s, url: i.start_s === null ? null : timestampUrl(youtubeId, i.start_s) }));
  return {
    summary: note.summary,
    takeaways: timed(note.takeaways),
    actions: timed(note.actions),
    facts: timed(note.facts),
    terms: note.terms,
    source: note.source,
    createdAt: note.created_at,
  };
}

function askDto(row: AskRow) {
  return {
    id: row.id,
    question: row.question,
    answer: row.answer,
    coverage: row.coverage,
    disagreements: row.disagreements,
    sources: row.sources.map((s) => ({ ...s, url: timestampUrl(s.youtubeId, s.startS) })),
    createdAt: row.created_at,
  };
}

function historyImportDto(row: HistoryImportRow) {
  return {
    id: row.id,
    fileName: row.file_name,
    entriesTotal: row.entries_total,
    eventsCreated: row.events_created,
    eventsDuplicate: row.events_duplicate,
    videosNew: row.videos_new,
    skippedRemoved: row.skipped_removed,
    skippedAds: row.skipped_ads,
    skippedInvalid: row.skipped_invalid,
    firstWatchedAt: row.first_watched_at,
    lastWatchedAt: row.last_watched_at,
    createdAt: row.created_at,
  };
}

const LIBRARY_FILTERS = new Set<LibraryFilter>(['all', 'analyzed', 'not_analyzed', 'failed', 'in_progress', 'favorites', 'notes']);

function intParam(value: string | null, fallback: number, min: number, max: number): number {
  const n = value === null ? NaN : Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export { searchTerms } from '../search/search-service.ts';

// --- statické soubory klienta ----------------------------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

async function serveStatic(staticDir: string, pathname: string, res: ServerResponse): Promise<boolean> {
  const root = normalize(staticDir + sep);
  let file = normalize(join(root, decodeURIComponent(pathname)));
  if (!file.startsWith(root)) return false;
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file');
  } catch {
    // SPA: neznámé cesty bez přípony obslouží index.html (klientský router).
    if (extname(pathname)) return false;
    file = join(root, 'index.html');
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

// --- router -------------------------------------------------------------------

export function createApp(options: AppOptions): Server {
  const { service, repository, userId } = options;
  const sync = options.sync ?? null;
  const search = options.search ?? new SearchService({ repository, embedder: null });

  function requireSync(): GoogleSyncService {
    if (!sync) {
      throw new HttpError(503, 'GOOGLE_NOT_CONFIGURED', 'Připojení účtu není nastavené: chybí GOOGLE_CLIENT_ID a GOOGLE_CLIENT_SECRET v prostředí serveru.');
    }
    return sync;
  }

  async function googleStatus() {
    if (!sync) return { configured: false, connected: false };
    const { connection, jobs, autoRunsLast24h, running } = await sync.status(userId);
    return {
      configured: true,
      connected: connection !== null,
      status: connection?.status ?? null,
      connectedAt: connection?.connected_at ?? null,
      analyzeFrom: connection?.analyze_from ?? null,
      accessType: connection?.access_type ?? null,
      lastSyncAt: connection?.last_sync_at ?? null,
      nextSyncAt: connection?.next_sync_at ?? null,
      lastExportTime: connection?.last_export_time ?? null,
      lastError: connection?.last_error ?? null,
      running,
      dailyLimit: sync.dailyLimit,
      autoRunsLast24h,
      analyzerConfigured: service.analyzerConfigured,
      jobs: jobs.map((j) => ({
        state: j.state,
        startTime: j.start_time,
        exportTime: j.export_time,
        error: j.error,
        createdAt: j.created_at,
        finishedAt: j.finished_at,
      })),
    };
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    let match: RegExpMatchArray | null;

    const auth = options.auth ?? null;
    if (!auth && isRemote(req)) {
      throw new HttpError(403, 'REMOTE_DISABLED', 'Server je bez hesla dostupný jen z tohoto počítače. Nastav APP_PASSWORD v server/.env.');
    }

    if (method === 'GET' && path === '/api/health') {
      return send(res, 200, { ok: true });
    }

    if (method === 'GET' && path === '/api/auth/status') {
      return send(res, 200, { required: auth !== null, authenticated: auth === null || auth.verify(sessionToken(req)) });
    }

    if (method === 'POST' && path === '/api/auth/login') {
      if (!auth) return send(res, 200, { required: false, token: null });
      const client = clientAddress(req);
      if (auth.blocked(client)) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Příliš mnoho špatných pokusů. Zkus to za 15 minut.');
      const body = (await readJson(req)) as { password?: unknown } | null;
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!auth.checkPassword(password)) {
        auth.recordFailure(client);
        await new Promise((resolve) => setTimeout(resolve, LOGIN_FAILURE_DELAY_MS));
        throw new HttpError(401, 'WRONG_PASSWORD', 'Špatné heslo.');
      }
      const session = auth.issue();
      res.setHeader('set-cookie', sessionCookie(session.token, session.maxAgeS, viaHttps(req)));
      return send(res, 200, { required: true, token: session.token });
    }

    if (method === 'POST' && path === '/api/auth/logout') {
      res.setHeader('set-cookie', clearedCookie(viaHttps(req)));
      return send(res, 200, { ok: true });
    }

    // Všechno ostatní z API jen s relací. Statické soubory webu (bez dat) jsou volné,
    // aby se dala načíst přihlašovací stránka.
    if (auth && path.startsWith('/api/') && !auth.verify(sessionToken(req))) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'Přihlas se.');
    }

    if (method === 'GET' && path === '/api/config') {
      return send(res, 200, { analyzerConfigured: service.analyzerConfigured, model: options.model });
    }

    if (method === 'GET' && path === '/api/google/status') {
      return send(res, 200, await googleStatus());
    }

    if (method === 'GET' && path === '/api/google/connect') {
      return redirect(res, requireSync().authorizationUrl());
    }

    // Návrat z Google po souhlasu (prohlížeč, ne fetch): výsledek předáme klientovi v adrese.
    if (method === 'GET' && path === '/api/google/callback') {
      const s = requireSync();
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state') ?? '';
      const denied = url.searchParams.get('error');
      if (denied || !code) return redirect(res, `/?google=error&reason=${encodeURIComponent(denied ?? 'NO_CODE')}`);
      try {
        await s.completeConnection(userId, code, state);
      } catch (error) {
        if (error instanceof SyncError) return redirect(res, `/?google=error&reason=${encodeURIComponent(error.code)}`);
        throw error;
      }
      // První export se spustí hned; analýza se týká jen videí zhlédnutých od teď.
      void s.sync(userId).catch(() => undefined);
      return redirect(res, '/?google=connected');
    }

    if (method === 'POST' && path === '/api/google/sync') {
      const outcome = await requireSync().sync(userId, { force: url.searchParams.get('force') === '1' });
      return send(res, 200, { outcome, status: await googleStatus() });
    }

    if (method === 'POST' && path === '/api/google/disconnect') {
      await requireSync().disconnect(userId);
      return send(res, 200, await googleStatus());
    }

    // Rozšíření prohlížeče: „právě sleduji toto video“. Vyžaduje JSON (readJson), takže cizí
    // web ho kvůli CORS preflightu poslat nemůže; rozšíření má k localhostu oprávnění.
    if (method === 'POST' && path === '/api/live/watch') {
      if (!options.live) throw new HttpError(503, 'LIVE_NOT_CONFIGURED', 'Živé hlášení není na serveru zapnuté.');
      const result = await options.live.report(userId, await readJson(req));
      return send(res, 200, {
        analysis: result.analysis,
        reason: result.reason ?? null,
        topic: result.topic ?? null,
        eventCreated: result.eventCreated,
        autoRunsLast24h: result.autoRunsLast24h,
        dailyLimit: result.dailyLimit,
        video: videoDto(result.video),
        run: result.run ? runDto(result.run) : null,
      });
    }

    if (method === 'POST' && path === '/api/live/progress') {
      const body = await readJson(req);
      const saved = options.feed ? (await options.feed.progress(userId, body)).saved : false;
      const live = options.live ? await options.live.progress(userId, body) : null;
      return send(res, 200, {
        saved,
        ...(live
          ? {
              analysis: live.analysis,
              reason: live.reason ?? null,
              topic: live.topic ?? null,
              autoRunsLast24h: live.autoRunsLast24h,
              dailyLimit: live.dailyLimit,
              videoId: live.video.id,
              run: live.run ? runDto(live.run) : null,
            }
          : {}),
      });
    }

    if (path.startsWith('/api/feed')) {
      const feed = options.feed;
      if (!feed) throw new HttpError(503, 'FEED_NOT_CONFIGURED', 'Feed není na serveru zapnutý.');
      if (method === 'GET' && path === '/api/feed') return send(res, 200, await feed.list(userId));
      if (method === 'POST' && path === '/api/feed/refresh') {
        const result = await feed.refresh(userId);
        return send(res, 200, { result, feed: await feed.list(userId) });
      }
      if (path === '/api/feed/settings') {
        if (method === 'GET') return send(res, 200, await feed.settings(userId));
        if (method === 'PUT') {
          await feed.saveSettings(userId, await readJson(req));
          return send(res, 200, { feed: await feed.list(userId) });
        }
      }
      if (method === 'POST' && path === '/api/feed/goals') {
        const body = (await readJson(req)) as { label?: unknown } | null;
        return send(res, 200, await feed.addGoal(userId, body?.label));
      }
      if (method === 'DELETE' && (match = path.match(new RegExp(`^/api/feed/goals/(${UUID})$`)))) {
        return send(res, 200, await feed.deleteGoal(userId, match[1]!));
      }
      if (path === '/api/feed/intent') {
        if (method === 'POST') {
          const body = (await readJson(req)) as { request?: unknown } | null;
          return send(res, 200, { intent: await feed.findForIntent(userId, body?.request) });
        }
        if (method === 'GET') return send(res, 200, { items: await feed.intents(userId) });
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/feed/items/(${UUID})/(open|like|unlike|dismiss)$`)))) {
        await feed.feedback(userId, match[1]!, match[2] as 'open' | 'like' | 'unlike' | 'dismiss');
        return send(res, 200, { ok: true });
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/feed/items/(${UUID})/block-channel$`)))) {
        await feed.blockChannel(userId, match[1]!);
        return send(res, 200, { ok: true });
      }
    }

    if (path.startsWith('/api/overview')) {
      const overview = options.overview;
      if (!overview) throw new HttpError(503, 'OVERVIEW_NOT_CONFIGURED', 'Přehled není na serveru zapnutý.');
      if (method === 'GET' && path === '/api/overview') return send(res, 200, await overview.state(userId));
      if (method === 'POST' && path === '/api/overview/refresh') {
        const topics = await overview.rebuild(userId, { rename: url.searchParams.get('rename') === '1' });
        return send(res, 200, { topics, state: await overview.state(userId) });
      }
      if (method === 'GET' && (match = path.match(new RegExp(`^/api/overview/topics/(${UUID})$`)))) {
        return send(res, 200, await overview.topic(userId, match[1]!));
      }
      if (method === 'GET' && (match = path.match(new RegExp(`^/api/overview/topics/(${UUID})/videos$`)))) {
        return send(
          res,
          200,
          await overview.topicVideos(userId, match[1]!, {
            subtopic: url.searchParams.get('subtopic'),
            offset: Number(url.searchParams.get('offset') ?? 0) || 0,
            limit: Number(url.searchParams.get('limit') ?? 30) || 30,
          }),
        );
      }
      if ((match = path.match(new RegExp(`^/api/overview/topics/(${UUID})/recommendations(/search)?$`)))) {
        const search = match[2] === '/search';
        if ((search && method === 'POST') || (!search && method === 'GET')) {
          if (!options.feed) throw new HttpError(503, 'FEED_NOT_CONFIGURED', 'Doporučení potřebují feed (YOUTUBE_API_KEY a embeddingy).');
          const body = search ? ((await readJson(req)) as { subtopic?: unknown } | null) : null;
          const raw = search ? body?.subtopic : url.searchParams.get('subtopic');
          const subtopic = typeof raw === 'string' && new RegExp(`^${UUID}$`).test(raw) ? raw : null;
          const target = await overview.recommendationTarget(userId, match[1]!, subtopic);
          return send(res, 200, await options.feed.forTopic(userId, target, { search }));
        }
      }
      if (method === 'PUT' && (match = path.match(new RegExp(`^/api/overview/topics/(${UUID})/kind$`)))) {
        const body = (await readJson(req)) as { kind?: unknown } | null;
        await overview.setTopicKind(userId, match[1]!, body?.kind);
        // Feed hned přepočítá, co je učení; nové vzdělávací téma dohledá na pozadí.
        await options.feed?.learningChanged(userId, body?.kind === 'learn');
        return send(res, 200, await overview.state(userId));
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/overview/topics/(${UUID})/card$`)))) {
        await overview.refreshCard(userId, match[1]!);
        return send(res, 200, await overview.topic(userId, match[1]!));
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/overview/topics/(${UUID})/fill$`)))) {
        const body = (await readJson(req)) as { count?: unknown } | null;
        const result = await overview.fill(userId, match[1]!, body?.count);
        return send(res, 202, result);
      }
    }

    if (path.startsWith('/api/discover')) {
      const discover = options.discover;
      if (!discover) throw new HttpError(503, 'DISCOVER_NOT_CONFIGURED', 'Objevuj není na serveru zapnuté.');
      if (method === 'GET' && path === '/api/discover') return send(res, 200, await discover.state(userId));
      if (method === 'POST' && path === '/api/discover/refresh') {
        const result = await discover.refresh(userId);
        return send(res, 200, { result, state: await discover.state(userId) });
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/discover/recommendations/(${UUID})/dismiss$`)))) {
        await discover.dismiss(userId, match[1]!);
        return send(res, 200, { ok: true });
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/discover/recommendations/(${UUID})/open$`)))) {
        await discover.open(userId, match[1]!);
        return send(res, 200, { ok: true });
      }
      // Analýza doporučeného videa: přidá ho do knihovny a spustí analýzu (ručně, mimo denní limit).
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/discover/recommendations/(${UUID})/analyze$`)))) {
        const youtubeId = await discover.open(userId, match[1]!);
        const result = await service.requestImport(userId, youtubeId);
        return send(res, result.outcome === 'started' ? 202 : 200, {
          outcome: result.outcome,
          video: videoDto(result.video),
          run: runDto(result.run),
        });
      }
    }

    if (method === 'POST' && path === '/api/imports') {
      const body = (await readJson(req)) as { url?: unknown };
      if (typeof body?.url !== 'string' || !body.url.trim()) {
        throw new HttpError(400, 'INVALID_URL', 'Pole `url` je povinné.');
      }
      const result = await service.requestImport(userId, body.url);
      return send(res, result.outcome === 'started' ? 202 : 200, {
        outcome: result.outcome,
        video: videoDto(result.video),
        run: runDto(result.run),
      });
    }

    if (method === 'GET' && path === '/api/library') {
      const filterParam = url.searchParams.get('filter') ?? 'all';
      const filter = LIBRARY_FILTERS.has(filterParam as LibraryFilter) ? (filterParam as LibraryFilter) : 'all';
      const limit = intParam(url.searchParams.get('limit'), 50, 1, 200);
      const offset = intParam(url.searchParams.get('offset'), 0, 0, 1_000_000);
      const q = (url.searchParams.get('q') ?? '').slice(0, 200);
      const [{ rows, total }, summary] = await Promise.all([
        repository.listLibrary(userId, { filter, q, limit, offset }),
        repository.librarySummary(userId),
      ]);
      return send(res, 200, {
        filter,
        q,
        limit,
        offset,
        total,
        summary: {
          videos: summary.videos,
          analyzed: summary.analyzed,
          watchEvents: summary.watch_events,
          firstWatchedAt: summary.first_watched_at,
          lastWatchedAt: summary.last_watched_at,
        },
        items: rows.map((row) => ({
          ...videoDto(row),
          addedAt: row.added_at,
          status: row.latest_status,
          errorCode: row.latest_error_code,
          segmentCount: row.segment_count,
          watchCount: row.watch_count,
          lastWatchedAt: row.last_watched_at,
          favorite: row.favorite,
          noteCount: row.note_count,
        })),
      });
    }

    if (method === 'POST' && path === '/api/history-imports') {
      const text = await readText(req, MAX_HISTORY_BYTES);
      const rawName = req.headers['x-file-name'];
      let fileName: string | null = null;
      if (typeof rawName === 'string' && rawName) {
        try {
          fileName = decodeURIComponent(rawName).slice(0, 255);
        } catch {
          fileName = null;
        }
      }
      let parsed;
      try {
        parsed = parseTakeoutText(text);
      } catch (error) {
        if (error instanceof TakeoutFormatError) throw new HttpError(422, error.code, error.message);
        throw error;
      }
      const result = await repository.importWatchHistory(userId, fileName, parsed);
      options.onHistoryImported?.();
      return send(res, 201, { import: historyImportDto(result) });
    }

    if (method === 'GET' && path === '/api/history-imports') {
      const rows = await repository.listHistoryImports(userId, 20);
      return send(res, 200, { items: rows.map(historyImportDto) });
    }

    /** Hvězdička a vlastní poznámky k videu (pro panel i stránku videa). */
    const personalOf = async (videoId: string) => {
      const p = options.personal ? await options.personal.forVideo(userId, videoId) : { favorite: false, notes: [] };
      return { favorite: p.favorite, myNotes: p.notes };
    };
    const requirePersonal = () => {
      if (!options.personal) throw new HttpError(503, 'PERSONAL_NOT_CONFIGURED', 'Poznámky nejsou na serveru zapnuté.');
      return options.personal;
    };
    const personalDto = (r: { videoId: string; favorite: boolean; notes: unknown[] }) => ({ videoId: r.videoId, favorite: r.favorite, myNotes: r.notes });

    // Oblíbené a poznámky podle YouTube ID (video se přidá do knihovny bez analýzy).
    if (method === 'POST' && (match = path.match(/^\/api\/youtube\/([A-Za-z0-9_-]{11})\/favorite$/))) {
      const body = (await readJson(req)) as { favorite?: unknown } | null;
      return send(res, 200, personalDto(await requirePersonal().setFavorite(userId, match[1]!, body?.favorite)));
    }
    if (method === 'POST' && (match = path.match(/^\/api\/youtube\/([A-Za-z0-9_-]{11})\/notes$/))) {
      const body = (await readJson(req)) as { text?: unknown; startS?: unknown } | null;
      return send(res, 200, personalDto(await requirePersonal().addNote(userId, match[1]!, body)));
    }
    if ((match = path.match(new RegExp(`^/api/notes/(${UUID})$`)))) {
      if (method === 'PATCH') {
        const body = (await readJson(req)) as { text?: unknown } | null;
        return send(res, 200, personalDto(await requirePersonal().updateNote(userId, match[1]!, body)));
      }
      if (method === 'DELETE') return send(res, 200, personalDto(await requirePersonal().deleteNote(userId, match[1]!)));
    }

    // Stav videa podle YouTube ID (pro boční panel rozšíření): analýza, přínos, novost.
    if (method === 'GET' && (match = path.match(/^\/api\/youtube\/([A-Za-z0-9_-]{11})$/))) {
      const youtubeId = match[1]!;
      const video = await repository.findVideoByYoutubeId(youtubeId);
      const goals = options.feed ? await options.feed.goalsForYoutube(userId, youtubeId) : [];
      if (!video || !(await repository.isInLibrary(userId, video.id))) {
        return send(res, 200, { youtubeId, video: null, run: null, takeaway: null, note: null, novelty: null, goals, segments: [], favorite: false, myNotes: [] });
      }
      const analysisRunId = video.current_analysis_run_id;
      const [runs, takeaway, note, novelty, segments] = await Promise.all([
        repository.listRuns(video.id),
        repository.findTakeaway(video.id),
        analysisRunId ? repository.findNoteForRun(analysisRunId) : null,
        analysisRunId ? search.novelty(userId, video.id).then((r) => r?.summary ?? null) : null,
        analysisRunId ? repository.listEffectiveSegments(analysisRunId) : [],
      ]);
      return send(res, 200, {
        youtubeId,
        video: videoDto(video),
        run: runs[0] ? runDto(runs[0]) : null,
        takeaway: takeaway?.text
          ? {
              text: takeaway.text,
              source: takeaway.source,
              points: takeaway.points.map((p) => ({ text: p.text, startS: p.start_s })),
            }
          : null,
        note: note ? noteDto(youtubeId, note) : null,
        novelty,
        goals,
        ...(await personalOf(video.id)),
        // Části videa z analýzy (pro živé „Už zaznělo“ v panelu).
        segments: segments.map((s) => ({ startS: s.start_s, endS: s.end_s, topic: s.topic, insight: s.insight })),
      });
    }

    // 👍/👎 k cíli přímo z YouTube (boční panel); vrací cíle s hodnocením tohoto videa.
    if (method === 'POST' && (match = path.match(new RegExp(`^/api/youtube/([A-Za-z0-9_-]{11})/goals/(${UUID})$`)))) {
      if (!options.feed) throw new HttpError(503, 'FEED_NOT_CONFIGURED', 'Cíle potřebují feed (embeddingy).');
      const body = (await readJson(req)) as { value?: unknown; title?: unknown } | null;
      return send(res, 200, { goals: await options.feed.rateYoutubeForGoal(userId, match[2]!, match[1]!, body?.value, body?.title) });
    }

    // Záznam vlastního používání: web hlásí otevřené stránky a výběr k analýze.
    if (path === '/api/activity') {
      const activity = options.activity;
      if (!activity) throw new HttpError(503, 'ACTIVITY_NOT_CONFIGURED', 'Záznam používání není na serveru zapnutý.');
      if (method === 'POST') {
        if (!(await activity.recordClient(userId, await readJson(req)))) throw new HttpError(400, 'INVALID_ACTIVITY', 'Neznámá událost.');
        return send(res, 200, { ok: true });
      }
      if (method === 'GET') return send(res, 200, await activity.report(userId, intParam(url.searchParams.get('days'), 7, 1, 90)));
    }

    // Útrata za volání modelu (tokeny, s cenami z prostředí i USD/Kč).
    if (method === 'GET' && path === '/api/usage') {
      if (!options.db) throw new HttpError(503, 'USAGE_NOT_CONFIGURED', 'Přehled útraty není na serveru zapnutý.');
      const days = intParam(url.searchParams.get('days'), 7, 1, 90);
      const report = await usageReport(options.db, { days, prices: options.prices ?? null });
      return send(res, 200, { ...report, budget: options.budget ? await options.budget.status() : null });
    }

    if (method === 'GET' && (match = path.match(new RegExp(`^/api/videos/(${UUID})$`)))) {
      const detail = await service.getVideoDetail(userId, match[1]!);
      return send(res, 200, {
        video: videoDto(detail.video),
        runs: detail.runs.map(runDto),
        segments: detail.segments.map((s) => segmentDto(detail.video.youtube_id, s)),
        watches: detail.watches.map((w) => ({ watchedAt: w.watched_at, product: w.product })),
        note: detail.note ? noteDto(detail.video.youtube_id, detail.note) : null,
        ...(await personalOf(detail.video.id)),
      });
    }

    if (method === 'POST' && (match = path.match(new RegExp(`^/api/videos/(${UUID})/analyze$`)))) {
      const result = await service.analyze(userId, match[1]!);
      return send(res, result.outcome === 'started' ? 202 : 200, {
        outcome: result.outcome,
        video: videoDto(result.video),
        run: runDto(result.run),
      });
    }

    if ((match = path.match(new RegExp(`^/api/segments/(${UUID})/correction$`)))) {
      if (method === 'PUT') {
        const segment = await service.correctSegment(userId, match[1]!, await readJson(req));
        const video = await repository.findVideo(segment.video_id);
        return send(res, 200, { segment: segmentDto(video!.youtube_id, segment) });
      }
      if (method === 'DELETE') {
        const segment = await service.revertSegment(userId, match[1]!);
        const video = await repository.findVideo(segment.video_id);
        return send(res, 200, { segment: segmentDto(video!.youtube_id, segment) });
      }
    }

    if (path === '/api/ask') {
      const ask = options.ask;
      if (!ask) throw new HttpError(503, 'ASK_NOT_CONFIGURED', 'Odpovědi nejsou na serveru zapnuté.');
      if (method === 'POST') {
        const body = (await readJson(req)) as { question?: unknown } | null;
        return send(res, 200, { ask: askDto(await ask.ask(userId, body?.question)) });
      }
      if (method === 'GET') return send(res, 200, { configured: ask.configured, items: (await ask.history(userId)).map(askDto) });
    }

    if (method === 'GET' && path === '/api/search') {
      const q = (url.searchParams.get('q') ?? '').slice(0, 300);
      const { terms, semantic, results } = await search.search(userId, q, 30);
      return send(res, 200, {
        query: q,
        terms,
        semantic,
        results: results.map((row) => ({
          segmentId: row.segment_id,
          videoId: row.video_id,
          youtubeId: row.youtube_id,
          title: row.title,
          channelName: row.channel_name,
          thumbnailUrl: row.thumbnail_url ?? thumbnailUrl(row.youtube_id),
          startS: row.start_s,
          endS: row.end_s,
          topic: row.topic,
          insight: row.insight,
          visualEvidence: row.visual_evidence,
          corrected: row.corrected,
          url: timestampUrl(row.youtube_id, row.start_s),
          rank: row.rank,
          match: row.match,
        })),
      });
    }

    if (method === 'GET' && (match = path.match(new RegExp(`^/api/videos/(${UUID})/similar$`)))) {
      await service.getVideoDetail(userId, match[1]!); // 404 pro video mimo knihovnu
      const rows = await search.similarVideos(userId, match[1]!, 6);
      return send(res, 200, {
        enabled: search.semanticEnabled,
        items: rows.map((r) => ({
          videoId: r.video_id,
          youtubeId: r.youtube_id,
          title: r.title,
          channelName: r.channel_name,
          thumbnailUrl: r.thumbnail_url ?? thumbnailUrl(r.youtube_id),
          similarity: r.similarity,
          segment: { id: r.segment_id, startS: r.start_s, topic: r.topic, url: timestampUrl(r.youtube_id, r.start_s) },
        })),
      });
    }

    if ((match = path.match(/^\/api\/previews\/([A-Za-z0-9_-]{11})$/))) {
      const previews = options.previews;
      if (!previews) throw new HttpError(503, 'PREVIEW_NOT_CONFIGURED', 'Náhled není na serveru zapnutý.');
      if (method === 'GET') return send(res, 200, await previews.get(userId, match[1]!));
      if (method === 'POST') {
        const body = (await readJson(req)) as { confirm?: unknown } | null;
        await previews.create(userId, match[1]!, body?.confirm === true);
        return send(res, 200, await previews.get(userId, match[1]!));
      }
    }

    if (path === '/api/goals' || path.startsWith('/api/goals/')) {
      const feed = options.feed;
      if (!feed) throw new HttpError(503, 'FEED_NOT_CONFIGURED', 'Cíle potřebují feed (embeddingy).');
      // Ke krokům se náhled připraví dopředu; u kroku je vidět, jestli je hotový.
      const withPreviews = async <T extends { goals: Array<{ step: { youtubeId: string } | null }> }>(state: T) => {
        const ids = state.goals.flatMap((g) => (g.step ? [g.step.youtubeId] : []));
        const previews = options.previews;
        if (!previews) return state;
        previews.prefetch(userId, ids);
        const ready = await previews.ready(ids);
        return { ...state, goals: state.goals.map((g) => (g.step ? { ...g, step: { ...g.step, previewReady: ready.has(g.step.youtubeId) } } : g)) };
      };
      if (method === 'GET' && path === '/api/goals') return send(res, 200, await withPreviews(await feed.goals(userId)));
      if (method === 'POST' && path === '/api/goals') {
        const body = (await readJson(req)) as { label?: unknown; weight?: unknown; videoId?: unknown } | null;
        await feed.addGoal(userId, body?.label, { weight: body?.weight, videoId: body?.videoId });
        return send(res, 200, await withPreviews(await feed.goals(userId)));
      }
      if (method === 'GET' && path === '/api/goals/suggest') {
        const videoId = url.searchParams.get('videoId') ?? '';
        if (!new RegExp(`^${UUID}$`).test(videoId)) throw new HttpError(400, 'INVALID_VIDEO', 'Chybí ID videa.');
        return send(res, 200, await feed.suggestGoal(userId, videoId));
      }
      if ((match = path.match(new RegExp(`^/api/goals/(${UUID})$`)))) {
        if (method === 'PATCH') {
          const body = (await readJson(req)) as { weight?: unknown } | null;
          await feed.setGoalWeight(userId, match[1]!, body?.weight);
          return send(res, 200, await withPreviews(await feed.goals(userId)));
        }
        if (method === 'DELETE') {
          await feed.deleteGoal(userId, match[1]!);
          return send(res, 200, await withPreviews(await feed.goals(userId)));
        }
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/goals/(${UUID})/videos/(${UUID})$`)))) {
        const body = (await readJson(req)) as { value?: unknown } | null;
        return send(res, 200, await withPreviews(await feed.rateGoalVideo(userId, match[1]!, match[2]!, body?.value)));
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/goals/(${UUID})/search$`)))) {
        const found = await feed.searchGoal(userId, match[1]!);
        return send(res, 200, { ...found, state: await withPreviews(found.state) });
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/goals/(${UUID})/step$`)))) {
        return send(res, 200, await withPreviews(await feed.stepAction(userId, match[1]!, await readJson(req))));
      }
      throw new HttpError(404, 'NOT_FOUND', 'Neznámý endpoint.');
    }

    if (path === '/api/learn' || path.startsWith('/api/learn/')) {
      const learn = options.learn;
      if (!learn) throw new HttpError(503, 'LEARN_NOT_CONFIGURED', 'Opakování není na serveru zapnuté.');
      if (method === 'GET' && path === '/api/learn') {
        learn.schedule(); // otázky k novým zápiskům na pozadí
        return send(res, 200, await learn.today(userId));
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/learn/cards/(${UUID})/dismiss$`)))) {
        return send(res, 200, await learn.dismiss(userId, match[1]!, await readJson(req)));
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/learn/cards/(${UUID})/review$`)))) {
        const body = (await readJson(req)) as { knew?: unknown } | null;
        const result = await learn.review(userId, match[1]!, body?.knew);
        await options.activity?.record(userId, 'recall', { knew: body?.knew === true });
        return send(res, 200, result);
      }
      if (method === 'POST' && (match = path.match(new RegExp(`^/api/learn/actions/(${UUID})$`)))) {
        const body = await readJson(req);
        const result = await learn.updateAction(userId, match[1]!, body);
        await options.activity?.record(userId, 'action', { status: (body as { status?: unknown }).status });
        return send(res, 200, result);
      }
      throw new HttpError(404, 'NOT_FOUND', 'Neznámý endpoint.');
    }

    if (method === 'GET' && path === '/api/today') {
      const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours')) || 24));
      const { rows, musicSkipped } = await repository.recentWatches(userId, hours);
      const days = Math.ceil(hours / 24);
      options.takeaways?.schedule(userId, days); // věty z popisu na pozadí
      const takeawaysPending = options.takeaways ? await options.takeaways.pending(userId, days) : 0;
      const items = await Promise.all(
        rows.map(async (r) => ({
          videoId: r.video_id,
          youtubeId: r.youtube_id,
          title: r.title,
          channelName: r.channel_name,
          thumbnailUrl: r.thumbnail_url ?? thumbnailUrl(r.youtube_id),
          lastWatchedAt: r.last_watched_at,
          publishedAt: r.published_at,
          viewCount: r.view_count === null ? null : Number(r.view_count),
          watchCount: r.watch_count,
          analyzed: r.analyzed,
          lastRunStatus: r.last_run_status,
          topic: r.topic_id ? { id: r.topic_id, label: r.topic_label, kind: r.topic_kind, analyzedVideos: r.analyzed_in_topic ?? 0 } : null,
          novelty: r.analyzed ? ((await search.novelty(userId, r.video_id))?.summary ?? null) : null,
          takeaway: r.takeaway_done
            ? {
                text: r.takeaway,
                source: r.takeaway_source,
                points: r.takeaway_points.map((p) => ({
                  text: p.text,
                  startS: p.start_s,
                  url: p.start_s != null ? timestampUrl(r.youtube_id, p.start_s) : null,
                })),
              }
            : null,
        })),
      );
      return send(res, 200, { hours, analyzerConfigured: service.analyzerConfigured, musicSkipped, takeawaysPending, items });
    }

    if (method === 'GET' && (match = path.match(new RegExp(`^/api/videos/(${UUID})/novelty$`)))) {
      await service.getVideoDetail(userId, match[1]!); // 404 pro video mimo knihovnu
      const result = await search.novelty(userId, match[1]!);
      return send(res, 200, {
        enabled: result !== null,
        summary: result?.summary ?? null,
        segments: (result?.segments ?? []).map((s) => ({
          segmentId: s.segment_id,
          kind: s.kind,
          similarity: s.similarity,
          nearest: s.nearest_video_id === null
            ? null
            : {
                videoId: s.nearest_video_id,
                title: s.nearest_title,
                topic: s.nearest_topic,
                startS: s.nearest_start_s,
                url: timestampUrl(s.nearest_youtube_id!, s.nearest_start_s!),
              },
        })),
      });
    }

    if (path.startsWith('/api/')) {
      throw new HttpError(404, 'NOT_FOUND', 'Neznámý endpoint.');
    }

    if (method === 'GET' && options.staticDir && (await serveStatic(options.staticDir, path, res))) {
      return;
    }
    throw new HttpError(404, 'NOT_FOUND', 'Nenalezeno.');
  }

  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (res.headersSent) return res.end();
      if (error instanceof HttpError || error instanceof ImportError || error instanceof SyncError || error instanceof DiscoverError || error instanceof AskError || error instanceof OverviewError || error instanceof FeedError || error instanceof LearnError || error instanceof PreviewError || error instanceof PersonalError) {
        return send(res, error.status, { error: { code: error.code, message: error.message } });
      }
      console.error('Neočekávaná chyba', error);
      send(res, 500, { error: { code: 'INTERNAL', message: 'Neočekávaná chyba serveru.' } });
    });
  });
}
