/**
 * YouTube Data API v3: search.list (100 jednotek kvóty) a videos.list (1 jednotka).
 * Tvar ověřený z discovery dokumentu (revize 20261204). Klíč jde v hlavičce, ne v URL.
 */
const BASE_URL = 'https://youtube.googleapis.com/youtube/v3';

export class YouTubeApiError extends Error {
  readonly code: string;
  readonly httpStatus: number | null;
  constructor(code: string, message: string, httpStatus: number | null = null) {
    super(message);
    this.name = 'YouTubeApiError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface YouTubeVideo {
  youtubeId: string;
  title: string;
  channelName: string | null;
  channelId: string | null;
  description: string | null;
  publishedAt: string | null;
  durationS: number | null;
  viewCount: number | null;
  likeCount: number | null;
  thumbnailUrl: string | null;
  live: boolean;
  /** Štítky autora (bývají jen u části videí). */
  tags?: string[];
  categoryId?: string | null;
}

/** ISO 8601 délka („PT1H2M3S“) → sekundy. */
export function parseIsoDuration(value: string | null | undefined): number | null {
  const m = value?.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return null;
  return (+(m[1] ?? 0)) * 86400 + (+(m[2] ?? 0)) * 3600 + (+(m[3] ?? 0)) * 60 + +(m[4] ?? 0);
}

export class YouTubeClient {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  /** Odhad spotřebované kvóty od startu (denní limit je 10 000 jednotek). */
  quotaUsed = 0;

  constructor(options: { apiKey: string; baseUrl?: string; fetchImpl?: typeof fetch }) {
    this.#apiKey = options.apiKey;
    this.#baseUrl = options.baseUrl ?? BASE_URL;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  /** ID videí pro dotaz (jen videa, bez živých přenosů se řeší až v detailu). */
  async search(q: string, options: { maxResults?: number; publishedAfter?: Date } = {}): Promise<string[]> {
    const params = new URLSearchParams({
      part: 'snippet',
      q,
      type: 'video',
      maxResults: String(options.maxResults ?? 25),
      safeSearch: 'moderate',
      order: 'relevance',
    });
    if (options.publishedAfter) params.set('publishedAfter', options.publishedAfter.toISOString());
    const body = await this.#get('search', params, 100);
    const items = Array.isArray(body['items']) ? body['items'] : [];
    return items
      .map((i) => (i as { id?: { videoId?: unknown } }).id?.videoId)
      .filter((id): id is string => typeof id === 'string' && /^[\w-]{11}$/.test(id));
  }

  async videos(ids: string[]): Promise<YouTubeVideo[]> {
    const out: YouTubeVideo[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const params = new URLSearchParams({ part: 'snippet,contentDetails,statistics', id: ids.slice(i, i + 50).join(','), maxResults: '50' });
      const body = await this.#get('videos', params, 1);
      for (const item of Array.isArray(body['items']) ? body['items'] : []) {
        const v = item as Record<string, any>;
        if (typeof v['id'] !== 'string' || typeof v['snippet']?.title !== 'string') continue;
        const thumbs = v['snippet']?.thumbnails ?? {};
        const views = Number(v['statistics']?.viewCount);
        const likes = Number(v['statistics']?.likeCount);
        out.push({
          youtubeId: v['id'],
          title: v['snippet'].title,
          channelName: v['snippet'].channelTitle ?? null,
          channelId: v['snippet'].channelId ?? null,
          description: typeof v['snippet'].description === 'string' ? v['snippet'].description.slice(0, 1000) : null,
          publishedAt: v['snippet'].publishedAt ?? null,
          durationS: parseIsoDuration(v['contentDetails']?.duration),
          viewCount: Number.isFinite(views) ? views : null,
          likeCount: v['statistics']?.likeCount !== undefined && Number.isFinite(likes) ? likes : null,
          thumbnailUrl: thumbs.medium?.url ?? thumbs.high?.url ?? thumbs.default?.url ?? null,
          live: (v['snippet'].liveBroadcastContent ?? 'none') !== 'none',
          tags: Array.isArray(v['snippet'].tags) ? v['snippet'].tags.filter((t: unknown): t is string => typeof t === 'string').slice(0, 30) : [],
          categoryId: typeof v['snippet'].categoryId === 'string' ? v['snippet'].categoryId : null,
        });
      }
    }
    return out;
  }

  /**
   * Nejnovější videa kanálu přes jeho playlist nahraných videí (UC… → UU…), 1 jednotka.
   * Neexistující nebo skrytý playlist vrací prázdný seznam.
   */
  async channelUploads(channelId: string, maxResults = 10): Promise<Array<{ youtubeId: string; publishedAt: string | null }>> {
    if (!/^UC[\w-]{22}$/.test(channelId)) return [];
    const params = new URLSearchParams({ part: 'contentDetails', playlistId: `UU${channelId.slice(2)}`, maxResults: String(maxResults) });
    let body: Record<string, unknown>;
    try {
      body = await this.#get('playlistItems', params, 1);
    } catch (error) {
      if (error instanceof YouTubeApiError && (error.httpStatus === 404 || error.code === 'playlistNotFound')) return [];
      throw error;
    }
    return (Array.isArray(body['items']) ? body['items'] : [])
      .map((i) => (i as { contentDetails?: { videoId?: unknown; videoPublishedAt?: unknown } }).contentDetails)
      .filter((c): c is { videoId: string; videoPublishedAt?: unknown } => typeof c?.videoId === 'string' && /^[\w-]{11}$/.test(c.videoId))
      .map((c) => ({ youtubeId: c.videoId, publishedAt: typeof c.videoPublishedAt === 'string' ? c.videoPublishedAt : null }));
  }

  /** @handle → ID kanálu (UC…), 1 jednotka; null, když kanál neexistuje. */
  async channelIdForHandle(handle: string): Promise<string | null> {
    const params = new URLSearchParams({ part: 'id', forHandle: handle.startsWith('@') ? handle : `@${handle}` });
    const body = await this.#get('channels', params, 1);
    const id = (Array.isArray(body['items']) ? body['items'][0] : undefined) as { id?: unknown } | undefined;
    return typeof id?.id === 'string' ? id.id : null;
  }

  async #get(resource: string, params: URLSearchParams, cost: number): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}/${resource}?${params}`, {
        headers: { 'x-goog-api-key': this.#apiKey },
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new YouTubeApiError('UNREACHABLE', 'YouTube Data API není dostupné.');
    }
    this.quotaUsed += cost;
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const error = (json['error'] ?? {}) as { status?: string; message?: string; errors?: Array<{ reason?: string }> };
      const reason = error.errors?.[0]?.reason ?? error.status ?? `HTTP_${response.status}`;
      const hint = reason === 'quotaExceeded' ? ' Denní kvóta YouTube API je vyčerpaná, zkus to zítra.' : '';
      throw new YouTubeApiError(reason, `${reason}: ${(error.message ?? '').slice(0, 300)}${hint}`, response.status);
    }
    return json;
  }
}
