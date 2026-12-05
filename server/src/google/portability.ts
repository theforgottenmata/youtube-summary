import { unzipSync } from 'fflate';
import { isTakeoutHtml, parseTakeoutHtmlItems } from '../history/takeout-html.ts';

/**
 * Klient Google Data Portability API v1. Tvar volání je ověřený z discovery dokumentu
 * (https://dataportability.googleapis.com/$discovery/rest?version=v1, revize 20261204).
 */
const BASE_URL = 'https://dataportability.googleapis.com/v1';

export type ArchiveState = 'STATE_UNSPECIFIED' | 'IN_PROGRESS' | 'COMPLETE' | 'FAILED' | 'CANCELLED';

export interface InitiatedArchive {
  archiveJobId: string;
  accessType: string | null;
}

export interface ArchiveStatus {
  state: ArchiveState;
  urls: string[];
  startTime: string | null;
  exportTime: string | null;
}

export class PortabilityError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  constructor(code: string, message: string, httpStatus: number) {
    super(message);
    this.name = 'PortabilityError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class PortabilityClient {
  readonly #fetch: typeof fetch;
  readonly #baseUrl: string;

  constructor(options: { fetchImpl?: typeof fetch; baseUrl?: string } = {}) {
    this.#fetch = options.fetchImpl ?? fetch;
    this.#baseUrl = options.baseUrl ?? BASE_URL;
  }

  async initiate(accessToken: string, resources: string[], startTime: Date | null): Promise<InitiatedArchive> {
    const body = await this.#call(accessToken, 'POST', '/portabilityArchive:initiate', {
      resources,
      ...(startTime ? { startTime: startTime.toISOString() } : {}),
    });
    if (typeof body['archiveJobId'] !== 'string') {
      throw new PortabilityError('INVALID_RESPONSE', 'Odpověď neobsahuje archiveJobId.', 200);
    }
    return {
      archiveJobId: body['archiveJobId'],
      accessType: typeof body['accessType'] === 'string' ? body['accessType'] : null,
    };
  }

  async state(accessToken: string, archiveJobId: string): Promise<ArchiveStatus> {
    const body = await this.#call(
      accessToken,
      'GET',
      `/archiveJobs/${encodeURIComponent(archiveJobId)}/portabilityArchiveState`,
    );
    const state = typeof body['state'] === 'string' ? (body['state'] as ArchiveState) : 'STATE_UNSPECIFIED';
    const urls = Array.isArray(body['urls']) ? body['urls'].filter((u): u is string => typeof u === 'string') : [];
    return {
      state,
      urls,
      startTime: typeof body['startTime'] === 'string' ? body['startTime'] : null,
      exportTime: typeof body['exportTime'] === 'string' ? body['exportTime'] : null,
    };
  }

  /** Odvolá tokeny a umožní nový souhlas (např. po jednorázovém přístupu). */
  async resetAuthorization(accessToken: string): Promise<void> {
    await this.#call(accessToken, 'POST', '/authorization:reset', {});
  }

  /** Stáhne soubor archivu z podepsané URL (bez autorizace, URL je dočasná). */
  async download(url: string): Promise<Uint8Array> {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') throw new PortabilityError('INVALID_URL', 'Archiv musí být na HTTPS.', 0);
    const response = await this.#fetch(parsed, { signal: AbortSignal.timeout(5 * 60_000) });
    if (!response.ok) {
      throw new PortabilityError(`DOWNLOAD_HTTP_${response.status}`, `Stažení archivu selhalo (HTTP ${response.status}).`, response.status);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async #call(accessToken: string, method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60_000),
    });
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const error = (json['error'] ?? {}) as { status?: string; message?: string };
      const status = error.status ?? `HTTP_${response.status}`;
      throw new PortabilityError(status, `${status}: ${(error.message ?? '').slice(0, 500)}`, response.status);
    }
    return json;
  }
}

/**
 * Z obsahu archivu (ZIP, případně přímo JSON) vytáhne záznamy aktivity ve tvaru Takeout.
 * Hledá soubory .json s polem záznamů (title/titleUrl/time) a HTML historii.
 */
export function extractActivityItems(bytes: Uint8Array): unknown[] {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const files: Array<[string, Uint8Array]> = isZip ? Object.entries(unzipSync(bytes)) : [['archive.json', bytes]];
  const decoder = new TextDecoder();
  const items: unknown[] = [];
  for (const [name, content] of files) {
    if (name.endsWith('/')) continue;
    const lower = name.toLowerCase();
    if (lower.endsWith('.json')) {
      let json: unknown;
      try {
        json = JSON.parse(decoder.decode(content).replace(/^﻿/, ''));
      } catch {
        continue;
      }
      if (Array.isArray(json) && json.some((x) => typeof x === 'object' && x !== null && ('titleUrl' in x || 'time' in x))) {
        items.push(...json);
      }
    } else if (lower.endsWith('.html')) {
      const text = decoder.decode(content);
      if (isTakeoutHtml(text)) items.push(...parseTakeoutHtmlItems(text));
    }
  }
  return items;
}
