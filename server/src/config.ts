import { fileURLToPath } from 'node:url';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  geminiApiKey: string | null;
  geminiModel: string;
  /** Jen pro testy proti lokální napodobenině API. */
  geminiBaseUrl: string | null;
  staticDir: string;
  userId: string;
  /** OAuth klient typu „Desktop app“ pro Data Portability API; bez něj je připojení účtu vypnuté. */
  googleClientId: string | null;
  googleClientSecret: string | null;
  /** Adresa, na kterou Google vrací po souhlasu. Musí to být adresa, na které běží tento server. */
  googleRedirectUri: string;
  tokenEncryptionKey: string | null;
  tokenKeyFile: string;
  /** Max. automatických analýz nově zhlédnutých videí za 24 h; 0 = vypnuto. */
  autoAnalyzeDailyLimit: number;
  /** Klíč YouTube Data API v3 pro doporučení nových videí; bez něj jen profil zájmů. */
  youtubeApiKey: string | null;
  /** Objevuj: profil z posledních N dní sledování. */
  discoverWindowDays: number;
  /** Jen pro testy proti napodobenině API. */
  youtubeBaseUrl: string | null;
  /** Model pro embeddingy (hledání podle významu); `off` = vypnuto. */
  embeddingModel: string | null;
  /** Jak často plánovač kontroluje export (ms). */
  syncIntervalMs: number;
}

const serverRoot = fileURLToPath(new URL('../', import.meta.url));

/** Konfigurace jen z proměnných prostředí. Klíč se nikde nevypisuje. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env['PORT'] ?? 3000),
    // Bez přihlášení: výchozí naslouchání jen na localhostu.
    host: env['HOST'] ?? '127.0.0.1',
    dataDir: env['DATA_DIR'] ?? `${serverRoot}data/pglite`,
    geminiApiKey: env['GEMINI_API_KEY']?.trim() || null,
    geminiModel: env['GEMINI_MODEL']?.trim() || 'gemini-4-hydrogen',
    geminiBaseUrl: env['GEMINI_BASE_URL']?.trim() || null,
    staticDir: env['STATIC_DIR'] ?? `${serverRoot}../web/dist/web/browser`,
    userId: 'local',
    googleClientId: env['GOOGLE_CLIENT_ID']?.trim() || null,
    googleClientSecret: env['GOOGLE_CLIENT_SECRET']?.trim() || null,
    googleRedirectUri:
      env['GOOGLE_REDIRECT_URI']?.trim() || `http://127.0.0.1:${Number(env['PORT'] ?? 3000)}/api/google/callback`,
    tokenEncryptionKey: env['TOKEN_ENCRYPTION_KEY']?.trim() || null,
    tokenKeyFile: env['TOKEN_KEY_FILE'] ?? `${serverRoot}data/token.key`,
    youtubeApiKey: env['YOUTUBE_API_KEY']?.trim() || null,
    discoverWindowDays: nonNegativeInt(env['DISCOVER_WINDOW_DAYS'], 30) || 30,
    youtubeBaseUrl: env['YOUTUBE_BASE_URL']?.trim() || null,
    embeddingModel: embeddingModel(env['EMBEDDING_MODEL']),
    autoAnalyzeDailyLimit: nonNegativeInt(env['AUTO_ANALYZE_DAILY_LIMIT'], 5),
    syncIntervalMs: nonNegativeInt(env['SYNC_INTERVAL_MINUTES'], 10) * 60_000 || 10 * 60_000,
  };
}

function nonNegativeInt(value: string | undefined, fallback: number): number {
  const n = value === undefined || value.trim() === '' ? NaN : Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

function embeddingModel(value: string | undefined): string | null {
  const model = value?.trim() || 'gemini-embedding-001';
  return model === 'off' ? null : model;
}
