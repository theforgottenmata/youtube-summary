/**
 * Převod HTML exportu historie z Google Takeout (výchozí formát) na stejné záznamy,
 * jaké má JSON export. Další zpracování (reklamy, odstraněná videa…) je pak společné.
 *
 * Struktura ověřená na skutečném českém exportu (4. 12. 2026, 7 999 záznamů):
 *   <div class="outer-cell …">
 *     <p class="mdl-typography--title">YouTube<br></p>
 *     <div class="content-cell … mdl-typography--body-1">
 *       Zhlédli jste video <a href="https://www.youtube.com/watch?v=…">Název</a><br>
 *       <a href="https://www.youtube.com/channel/…">Kanál</a><br>
 *       4. 12. 2026 12:39:01 SEČ<br>
 *     </div>
 *     <div class="content-cell … mdl-typography--caption"><b>Služby:</b><br>YouTube<br>…</div>
 *   </div>
 */

export interface RawTakeoutItem {
  header: string | null;
  title: string | null;
  titleUrl: string | null;
  subtitles: Array<{ name: string | null; url: string | null }>;
  time: string | null;
  details: Array<{ name: string }>;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/**
 * Takeout píše čas místně se zkratkou pásma. V ověřeném exportu měly všechny záznamy „SEČ“,
 * i ty letní, takže zkratku bereme jen jako určení oblasti a čas převádíme jako místní čas
 * v dané oblasti (včetně letního času). Odchylka max. 1 h, pokud Google myslí „SEČ“ doslova.
 */
const ZONE_BY_ABBREVIATION: Record<string, string> = {
  'SEČ': 'Europe/Prague',
  'SELČ': 'Europe/Prague',
  CET: 'Europe/Prague',
  CEST: 'Europe/Prague',
  UTC: 'UTC',
  GMT: 'UTC',
};

const MONTHS_EN: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Místní čas v dané oblasti → ISO v UTC. */
export function zonedToIso(
  parts: { year: number; month: number; day: number; hour: number; minute: number; second: number },
  timeZone: string,
): string | null {
  const { year, month, day, hour, minute, second } = parts;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = wall - zoneOffsetMs(wall, timeZone);
  utc = wall - zoneOffsetMs(utc, timeZone);
  const date = new Date(utc);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Česky „4. 12. 2026 12:39:01 SEČ“, anglicky „Dec 4, 2026, 12:39:01 PM CET“. */
export function parseTakeoutDate(text: string): string | null {
  const value = text.replace(/ | /g, ' ').trim();

  const cs = value.match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\S+)$/);
  if (cs) {
    const zone = ZONE_BY_ABBREVIATION[cs[7]!];
    if (!zone) return null;
    return zonedToIso(
      { day: +cs[1]!, month: +cs[2]!, year: +cs[3]!, hour: +cs[4]!, minute: +cs[5]!, second: +cs[6]! },
      zone,
    );
  }

  const en = value.match(/^([A-Za-z]{3,4})\s+(\d{1,2}),\s*(\d{4}),?\s+(\d{1,2}):(\d{2}):(\d{2})\s*([AP]M)\s+(\S+)$/i);
  if (en) {
    const month = MONTHS_EN[en[1]!.toLowerCase()];
    const zone = ZONE_BY_ABBREVIATION[en[8]!.toUpperCase()];
    if (!month || !zone) return null;
    let hour = +en[4]! % 12;
    if (en[7]!.toUpperCase() === 'PM') hour += 12;
    return zonedToIso({ day: +en[2]!, month, year: +en[3]!, hour, minute: +en[5]!, second: +en[6]! }, zone);
  }

  return null;
}

const LINK = /<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;

export function isTakeoutHtml(content: string): boolean {
  return content.includes('outer-cell') && content.includes('content-cell');
}

export function parseTakeoutHtmlItems(content: string): RawTakeoutItem[] {
  const cells = content.split(/<div class="outer-cell\b/).slice(1);
  return cells.map((cell) => {
    const header = cell.match(/mdl-typography--title">([\s\S]*?)<\/p>/);
    const body = cell.match(/mdl-typography--body-1">([\s\S]*?)<\/div>/)?.[1] ?? '';
    const caption = cell.match(/mdl-typography--caption">([\s\S]*?)<\/div>/)?.[1] ?? '';

    const links = [...body.matchAll(LINK)].map((m) => ({ url: decodeEntities(m[1]!), text: stripTags(m[2]!) }));
    const isChannel = (url: string) => /youtube\.com\/(channel|c|user|@)/.test(url);
    const target = links.find((l) => !isChannel(l.url)) ?? null;
    const channel = links.find((l) => isChannel(l.url)) ?? null;

    // Datum je poslední textový řádek těla, který vypadá jako datum.
    const lines = body
      .split(/<br\s*\/?>/i)
      .map(stripTags)
      .filter(Boolean);
    const time = lines.reverse().map(parseTakeoutDate).find((d) => d !== null) ?? null;

    const details = /google ads/i.test(stripTags(caption)) ? [{ name: 'From Google Ads' }] : [];

    return {
      header: header ? stripTags(header[1]!) : null,
      title: target?.text ?? null,
      titleUrl: target?.url ?? null,
      subtitles: channel ? [{ name: channel.text, url: channel.url }] : [],
      time,
      details,
    };
  });
}
