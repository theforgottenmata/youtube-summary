import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { thumbnailUrl, timestampUrl } from '../domain/youtube.ts';
import { videoTokenCount } from '../gemini/response.ts';
import type { EffectiveSegmentRow, Repository, RunRow, VideoRow } from '../db/repository.ts';
import { ImportError, type ImportService } from '../import/import-service.ts';

export interface AppOptions {
  service: ImportService;
  repository: Repository;
  /** Prototyp má jednoho lokálního uživatele; s přihlášením se ID vezme ze session. */
  userId: string;
  model: string | null;
  /** Složka se sestaveným Angular klientem; pokud existuje, server ji obsluhuje. */
  staticDir?: string | null;
}

const MAX_BODY_BYTES = 64 * 1024;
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

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const type = req.headers['content-type'] ?? '';
  if (!type.startsWith('application/json')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Očekáván JSON.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'BODY_TOO_LARGE', 'Tělo požadavku je příliš velké.');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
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

/** Slova dotazu: jen písmena a číslice, max. 8 slov. Nic dalšího nejde do tsquery. */
export function searchTerms(query: string): string[] {
  return (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
}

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

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    let match: RegExpMatchArray | null;

    if (method === 'GET' && path === '/api/health') {
      return send(res, 200, { ok: true });
    }

    if (method === 'GET' && path === '/api/config') {
      return send(res, 200, { analyzerConfigured: service.analyzerConfigured, model: options.model });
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
      const rows = await repository.listLibrary(userId);
      return send(res, 200, {
        items: rows.map((row) => ({
          ...videoDto(row),
          addedAt: row.added_at,
          status: row.latest_status,
          errorCode: row.latest_error_code,
          segmentCount: row.segment_count,
        })),
      });
    }

    if (method === 'GET' && (match = path.match(new RegExp(`^/api/videos/(${UUID})$`)))) {
      const detail = await service.getVideoDetail(userId, match[1]!);
      return send(res, 200, {
        video: videoDto(detail.video),
        runs: detail.runs.map(runDto),
        segments: detail.segments.map((s) => segmentDto(detail.video.youtube_id, s)),
      });
    }

    if (method === 'POST' && (match = path.match(new RegExp(`^/api/videos/(${UUID})/retry$`)))) {
      const result = await service.retry(userId, match[1]!);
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

    if (method === 'GET' && path === '/api/search') {
      const q = url.searchParams.get('q') ?? '';
      const terms = searchTerms(q);
      const rows = await repository.searchSegments(userId, terms, 30);
      return send(res, 200, {
        query: q,
        terms,
        results: rows.map((row) => ({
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
      if (error instanceof HttpError || error instanceof ImportError) {
        return send(res, error.status, { error: { code: error.code, message: error.message } });
      }
      console.error('Neočekávaná chyba', error);
      send(res, 500, { error: { code: 'INTERNAL', message: 'Neočekávaná chyba serveru.' } });
    });
  });
}
