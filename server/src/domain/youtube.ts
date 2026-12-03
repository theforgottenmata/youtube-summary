/** YouTube video ID: přesně 11 znaků z base64url abecedy. */
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

export function isYouTubeId(value: string): boolean {
  return VIDEO_ID.test(value);
}

/**
 * Vytáhne YouTube ID z odkazu (watch, youtu.be, shorts, embed, live) nebo z holého ID.
 * Vrací null, pokud vstup nelze jednoznačně rozpoznat.
 */
export function parseYouTubeId(input: string): string | null {
  const raw = input.trim();
  if (isYouTubeId(raw)) return raw;

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const host = url.hostname.toLowerCase();
  let candidate: string | null = null;

  if (host === 'youtu.be') {
    candidate = url.pathname.split('/')[1] ?? null;
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (url.pathname === '/watch') {
      candidate = url.searchParams.get('v');
    } else {
      const [, kind, id] = url.pathname.split('/');
      if (kind === 'shorts' || kind === 'embed' || kind === 'live' || kind === 'v') {
        candidate = id ?? null;
      }
    }
  }

  return candidate && isYouTubeId(candidate) ? candidate : null;
}

export function canonicalVideoUrl(youtubeId: string): string {
  return `https://www.youtube.com/watch?v=${youtubeId}`;
}

/** Odkaz na konkrétní místo ve videu, odvozený z uloženého času v sekundách. */
export function timestampUrl(youtubeId: string, startSeconds: number): string {
  const t = Math.max(0, Math.floor(startSeconds));
  return `${canonicalVideoUrl(youtubeId)}&t=${t}s`;
}

export function thumbnailUrl(youtubeId: string): string {
  return `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`;
}
