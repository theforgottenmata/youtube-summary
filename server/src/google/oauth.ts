import { createHash, randomBytes } from 'node:crypto';

export const YOUTUBE_ACTIVITY_SCOPE = 'https://www.googleapis.com/auth/dataportability.myactivity.youtube';
/** Název zdroje v Data Portability API odpovídá rozsahu bez předpony (1:1). */
export const YOUTUBE_ACTIVITY_RESOURCE = 'myactivity.youtube';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}

export interface TokenSet {
  accessToken: string;
  /** Google vrací refresh token jen při prvním souhlasu (prompt=consent ho vynutí). */
  refreshToken: string | null;
  expiresAt: Date;
  scope: string | null;
}

export class OAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'OAuthError';
    this.code = code;
  }
}

function base64url(buffer: Buffer): string {
  return buffer.toString('base64url');
}

/**
 * OAuth 2.0 pro „Desktop app“ klienta s PKCE. Přesměrování jde na loopback adresu serveru,
 * kterou Google u desktopových klientů povoluje bez registrace.
 */
export class GoogleOAuth {
  readonly #config: OAuthConfig;
  readonly #fetch: typeof fetch;
  /** Rozpracovaná přihlášení: state → PKCE verifier. Platí 10 minut. */
  readonly #pending = new Map<string, { verifier: string; expires: number }>();

  constructor(config: OAuthConfig) {
    this.#config = config;
    this.#fetch = config.fetchImpl ?? fetch;
  }

  createAuthorizationUrl(now = Date.now()): string {
    for (const [key, value] of this.#pending) if (value.expires < now) this.#pending.delete(key);
    const state = base64url(randomBytes(24));
    const verifier = base64url(randomBytes(48));
    this.#pending.set(state, { verifier, expires: now + 10 * 60_000 });

    const url = new URL(AUTH_URL);
    url.searchParams.set('client_id', this.#config.clientId);
    url.searchParams.set('redirect_uri', this.#config.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', YOUTUBE_ACTIVITY_SCOPE);
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', base64url(createHash('sha256').update(verifier).digest()));
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  async exchangeCode(code: string, state: string, now = Date.now()): Promise<TokenSet> {
    const pending = this.#pending.get(state);
    this.#pending.delete(state);
    if (!pending || pending.expires < now) {
      throw new OAuthError('INVALID_STATE', 'Přihlášení vypršelo nebo nepochází z této aplikace. Zkus se připojit znovu.');
    }
    return this.#tokenRequest(
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.#config.redirectUri,
        code_verifier: pending.verifier,
      },
      now,
    );
  }

  async refresh(refreshToken: string, now = Date.now()): Promise<TokenSet> {
    return this.#tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }, now);
  }

  async revoke(token: string): Promise<void> {
    await this.#fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => undefined);
  }

  async #tokenRequest(params: Record<string, string>, now: number): Promise<TokenSet> {
    const response = await this.#fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...params,
        client_id: this.#config.clientId,
        client_secret: this.#config.clientSecret,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const error = typeof body['error'] === 'string' ? body['error'] : `HTTP_${response.status}`;
      const description = typeof body['error_description'] === 'string' ? body['error_description'] : '';
      // invalid_grant = token vypršel nebo byl odvolán (v režimu Testing po 7 dnech).
      throw new OAuthError(error === 'invalid_grant' ? 'RECONNECT_REQUIRED' : 'TOKEN_ERROR', `${error}${description ? `: ${description}` : ''}`);
    }
    const accessToken = body['access_token'];
    if (typeof accessToken !== 'string') throw new OAuthError('TOKEN_ERROR', 'Odpověď neobsahuje access token.');
    const expiresIn = typeof body['expires_in'] === 'number' ? body['expires_in'] : 3600;
    return {
      accessToken,
      refreshToken: typeof body['refresh_token'] === 'string' ? body['refresh_token'] : null,
      expiresAt: new Date(now + expiresIn * 1000),
      scope: typeof body['scope'] === 'string' ? body['scope'] : null,
    };
  }
}
