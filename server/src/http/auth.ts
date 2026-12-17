import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/**
 * Přihlášení heslem pro server dostupný mimo tento počítač (např. přes Tailscale Funnel).
 *
 * Bez `APP_PASSWORD` se nic nemění: server odpovídá jen na adresách tohoto počítače a požadavky,
 * které přišly přes proxy z internetu, odmítne. S heslem potřebuje každý požadavek na API
 * relaci: webová aplikace cookie, rozšíření token v hlavičce `Authorization: Bearer`.
 *
 * Relace je podepsaná (HMAC) a nikde se neukládá: `<platnost do>.<náhodné>.<podpis>`. Klíč podpisu
 * je odvozený z hesla, takže změna hesla odhlásí všechna zařízení.
 */
export const SESSION_COOKIE = 'ke_session';
export const SESSION_DAYS = 90;
export const MIN_PASSWORD_LENGTH = 12;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

export class Auth {
  readonly #password: Buffer;
  readonly #key: Buffer;
  readonly #now: () => number;
  readonly #failures = new Map<string, number[]>();

  constructor(password: string, now: () => number = Date.now) {
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`APP_PASSWORD musí mít aspoň ${MIN_PASSWORD_LENGTH} znaků.`);
    }
    this.#password = sha256(password);
    this.#key = createHmac('sha256', 'knowledge-engine/session').update(password).digest();
    this.#now = now;
  }

  /** Porovnání v konstantním čase (otisky mají stejnou délku). */
  checkPassword(candidate: string): boolean {
    return timingSafeEqual(sha256(candidate), this.#password);
  }

  issue(): { token: string; maxAgeS: number } {
    const maxAgeS = SESSION_DAYS * 86_400;
    const payload = `${Math.floor(this.#now() / 1000) + maxAgeS}.${randomBytes(16).toString('base64url')}`;
    return { token: `${payload}.${this.#sign(payload)}`, maxAgeS };
  }

  verify(token: string | null): boolean {
    if (!token) return false;
    const dot = token.lastIndexOf('.');
    if (dot <= 0) return false;
    const payload = token.slice(0, dot);
    const expected = Buffer.from(this.#sign(payload));
    const given = Buffer.from(token.slice(dot + 1));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
    const expires = Number(payload.split('.')[0]);
    return Number.isFinite(expires) && expires * 1000 > this.#now();
  }

  /** Hrubá síla: po 10 chybách za 15 minut z jedné adresy další pokusy odmítá. */
  blocked(client: string): boolean {
    return this.#recent(client).length >= MAX_FAILURES;
  }

  recordFailure(client: string): void {
    this.#failures.set(client, [...this.#recent(client), this.#now()]);
  }

  #recent(client: string): number[] {
    const since = this.#now() - FAILURE_WINDOW_MS;
    return (this.#failures.get(client) ?? []).filter((t) => t > since);
  }

  #sign(payload: string): string {
    return createHmac('sha256', this.#key).update(payload).digest('base64url');
  }
}

function sha256(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}

/** Token relace z hlavičky (rozšíření) nebo z cookie (web). */
export function sessionToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7).trim() || null;
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === SESSION_COOKIE) return decodeURIComponent(rest.join('=')) || null;
  }
  return null;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Přišel požadavek zvenku? Proxy (Tailscale Funnel, Cloudflare…) přidává `X-Forwarded-*` nebo
 * `Forwarded`, a cizí doménu poznáme i podle hlavičky Host (chrání i před DNS rebindingem).
 */
export function isRemote(req: IncomingMessage): boolean {
  if (req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers.forwarded) return true;
  if (req.headers['tailscale-funnel-request']) return true;
  const host = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
  return host !== '' && !LOOPBACK_HOSTS.has(host);
}

/** Adresa klienta pro omezení pokusů: za proxy první z X-Forwarded-For. */
export function clientAddress(req: IncomingMessage): string {
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim();
  return forwarded || req.socket.remoteAddress || 'unknown';
}

export function sessionCookie(token: string, maxAgeS: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${secure ? '; Secure' : ''}`;
}

export function clearedCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** HTTPS za proxy (cookie pak dostane Secure). */
export function viaHttps(req: IncomingMessage): boolean {
  return String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim() === 'https';
}
