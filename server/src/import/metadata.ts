import { canonicalVideoUrl, thumbnailUrl } from '../domain/youtube.ts';

export interface VideoMetadata {
  title: string | null;
  channelName: string | null;
  thumbnailUrl: string | null;
}

export interface VideoMetadataFetcher {
  fetch(youtubeId: string): Promise<VideoMetadata | null>;
}

/**
 * Název, autor a náhled přes veřejný oEmbed endpoint YouTube (bez klíče a bez kvót Data API).
 * Doplňkové údaje: když selže, import pokračuje a v knihovně se ukáže jen ID videa.
 */
export class OEmbedMetadataFetcher implements VideoMetadataFetcher {
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}) {
    this.#fetch = options.fetchImpl ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? 5000;
  }

  async fetch(youtubeId: string): Promise<VideoMetadata | null> {
    const url = new URL('https://www.youtube.com/oembed');
    url.searchParams.set('url', canonicalVideoUrl(youtubeId));
    url.searchParams.set('format', 'json');
    try {
      const response = await this.#fetch(url, { signal: AbortSignal.timeout(this.#timeoutMs) });
      if (!response.ok) return null;
      const body = (await response.json()) as Record<string, unknown>;
      const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : null);
      return {
        title: text(body['title']),
        channelName: text(body['author_name']),
        thumbnailUrl: thumbnailUrl(youtubeId),
      };
    } catch {
      return null;
    }
  }
}
