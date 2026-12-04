import { parseYouTubeId } from '../domain/youtube.ts';
import { isTakeoutHtml, parseTakeoutHtmlItems } from './takeout-html.ts';

/**
 * Parser historie sledování YouTube z Google Takeout (formát JSON; HTML převádí takeout-html.ts).
 *
 * Očekávaný tvar (ověřeno z komunitních popisů, ne z oficiální specifikace):
 *   [{ "header": "YouTube", "title": "Watched …", "titleUrl": "https://www.youtube.com/watch?v=…",
 *      "subtitles": [{ "name": "Kanál", "url": "https://www.youtube.com/channel/…" }],
 *      "time": "2024-01-01T12:00:00.000Z", "details": [{ "name": "From Google Ads" }] }, …]
 *
 * - Záznam bez `titleUrl` = video bylo odstraněno nebo je soukromé.
 * - Záznam s `details` obsahujícím „Ads“ = reklama, ne zhlédnutí.
 * - Titulek může začínat lokalizovanou předponou („Watched “); známé předpony se odstraní.
 */

export interface WatchEntry {
  youtubeId: string;
  title: string | null;
  channelName: string | null;
  channelUrl: string | null;
  /** ISO 8601 v UTC. */
  watchedAt: string;
  product: string | null;
}

export interface TakeoutStats {
  total: number;
  removed: number;
  ads: number;
  invalid: number;
}

export interface TakeoutParseResult {
  entries: WatchEntry[];
  stats: TakeoutStats;
  firstWatchedAt: string | null;
  lastWatchedAt: string | null;
}

export class TakeoutFormatError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'TakeoutFormatError';
    this.code = code;
  }
}

/**
 * Lokalizované předpony titulku v JSON exportu. Anglická je z komunitních nástrojů; česká
 * „Zhlédli jste video“ je z HTML exportu (JSON v češtině jsme zatím neviděli); ostatní jsou odhad.
 */
const TITLE_PREFIXES = [/^Watched\s+/, /^Zhlédli jste video\s+/, /^Zhlédnuto:?\s+/, /^Shlédnuto:?\s+/, /^Pozrel(?:i|a)?:?\s+/, /^Angesehen:?\s+/];

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 500): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function cleanTitle(raw: string | null, url: string | null): string | null {
  if (!raw) return null;
  // U soukromých videí bývá místo titulku jen odkaz.
  if (url && raw.includes(url)) return null;
  let title = raw;
  for (const prefix of TITLE_PREFIXES) title = title.replace(prefix, '');
  title = title.trim();
  if (!title || /^https?:\/\//.test(title)) return null;
  return title;
}

function isAd(item: Json): boolean {
  const details = item['details'];
  return Array.isArray(details) && details.some((d) => isObject(d) && /ads/i.test(String(d['name'] ?? '')));
}

/** Přečte text souboru: JSON i výchozí HTML export. */
export function parseTakeoutText(content: string): TakeoutParseResult {
  const trimmed = content.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.startsWith('<')) {
    if (!isTakeoutHtml(trimmed)) {
      throw new TakeoutFormatError(
        'NOT_A_HISTORY',
        'HTML soubor nevypadá jako historie z Google Takeout. Nahraj soubor s historií sledování (historie-sledování.html nebo .json).',
      );
    }
    return parseTakeoutWatchHistory(parseTakeoutHtmlItems(trimmed));
  }
  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    throw new TakeoutFormatError('INVALID_JSON', 'Soubor není platný JSON.');
  }
  return parseTakeoutWatchHistory(json);
}

export function parseTakeoutWatchHistory(json: unknown): TakeoutParseResult {
  if (!Array.isArray(json)) {
    throw new TakeoutFormatError(
      'NOT_A_HISTORY',
      'Soubor nevypadá jako historie sledování z Takeout (očekáváno pole záznamů). Nahraj soubor s historií sledování, ne historii vyhledávání ani jiná data.',
    );
  }

  const stats: TakeoutStats = { total: json.length, removed: 0, ads: 0, invalid: 0 };
  const entries: WatchEntry[] = [];
  let first: string | null = null;
  let last: string | null = null;

  for (const item of json) {
    if (!isObject(item)) {
      stats.invalid++;
      continue;
    }
    if (isAd(item)) {
      stats.ads++;
      continue;
    }

    const time = text(item['time'], 64);
    const date = time ? new Date(time) : null;
    if (!date || Number.isNaN(date.getTime())) {
      stats.invalid++;
      continue;
    }

    const url = text(item['titleUrl'], 2000);
    if (!url) {
      stats.removed++;
      continue;
    }
    const youtubeId = parseYouTubeId(url);
    if (!youtubeId) {
      // Např. příspěvky komunity nebo jiné aktivity, které nejsou video.
      stats.invalid++;
      continue;
    }

    const channel = Array.isArray(item['subtitles']) ? item['subtitles'].find(isObject) : undefined;
    const watchedAt = date.toISOString();
    entries.push({
      youtubeId,
      title: cleanTitle(text(item['title']), url),
      channelName: channel ? text(channel['name'], 300) : null,
      channelUrl: channel ? text(channel['url'], 2000) : null,
      watchedAt,
      product: text(item['header'], 100),
    });
    if (!first || watchedAt < first) first = watchedAt;
    if (!last || watchedAt > last) last = watchedAt;
  }

  if (json.length > 0 && entries.length === 0 && stats.invalid === json.length) {
    throw new TakeoutFormatError(
      'NOT_A_HISTORY',
      'V souboru není žádné zhlédnuté video. Je to opravdu historie sledování YouTube?',
    );
  }

  return { entries, stats, firstWatchedAt: first, lastWatchedAt: last };
}
