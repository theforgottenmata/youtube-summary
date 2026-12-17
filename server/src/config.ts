import type { Prices } from './usage/usage-report.ts';
import { fileURLToPath } from 'node:url';

export interface Config {
  port: number;
  host: string;
  /** Heslo pro přístup zvenku (Tailscale Funnel…); `null` = jen tento počítač. */
  appPassword: string | null;
  dataDir: string;
  geminiApiKey: string | null;
  geminiModel: string;
  /** Snímků za sekundu při analýze videa; null = výchozí API (1). Obraz je většina ceny. */
  analysisFps: number | null;
  /** Úroveň přemýšlení modelu (low/medium/high/xhigh); null = výchozí modelu. */
  geminiThinking: string | null;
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
  /**
   * Max. automatických analýz nově zhlédnutých videí za 24 h; 0 = vypnuto (výchozí).
   * Videa k analýze si uživatel vybírá sám večer na stránce Dnes.
   */
  autoAnalyzeDailyLimit: number;
  /** Max. náhledů připravených dopředu ke krokům k cílům za 24 h; 0 = jen na kliknutí. */
  previewAutoDaily: number;
  /** Ceny za milion tokenů pro přehled útraty (PRICE_*); null = jen tokeny. */
  prices: Prices | null;
  /** Denní strop tokenů za model (GEMINI_DAILY_BUDGET_TOKENS); null = bez limitu. */
  dailyBudgetTokens: number | null;
  /** Denní strop v USD (GEMINI_DAILY_BUDGET_USD, jen s ceníkem); null = bez limitu. */
  dailyBudgetUsd: number | null;
  /** Složka se zálohami databáze. */
  backupDir: string;
  /** Kolik záloh nechat (nejstarší se mažou). */
  backupKeep: number;
  /** Jak často zálohovat (h); 0 = vypnuto. */
  backupIntervalHours: number;
  /** Max. automatických shrnutí z řeči za 24 h (témata učení, popis nic neříká); 0 = vypnuto. */
  speechDailyLimit: number;
  /** Nejdelší video k automatické analýze (min); delší jen ručně. */
  autoAnalyzeMaxMinutes: number;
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
  /** Rozestup exportů historie z Google (hodiny, min. 1). */
  syncExportHours: number;
}

const serverRoot = fileURLToPath(new URL('../', import.meta.url));

/** Konfigurace jen z proměnných prostředí. Klíč se nikde nevypisuje. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env['PORT'] ?? 3000),
    // Bez přihlášení: výchozí naslouchání jen na localhostu.
    host: env['HOST'] ?? '127.0.0.1',
    appPassword: env['APP_PASSWORD']?.trim() || null,
    dataDir: env['DATA_DIR'] ?? `${serverRoot}data/pglite`,
    geminiApiKey: env['GEMINI_API_KEY']?.trim() || null,
    geminiModel: env['GEMINI_MODEL']?.trim() || 'gemini-4-hydrogen',
    geminiBaseUrl: env['GEMINI_BASE_URL']?.trim() || null,
    analysisFps: analysisFps(env['ANALYSIS_FPS']),
    geminiThinking: geminiThinking(env['GEMINI_THINKING']),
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
    autoAnalyzeDailyLimit: nonNegativeInt(env['AUTO_ANALYZE_DAILY_LIMIT'], 0),
    speechDailyLimit: nonNegativeInt(env['SPEECH_DAILY_LIMIT'], 10),
    previewAutoDaily: nonNegativeInt(env['PREVIEW_AUTO_DAILY'], 6),
    prices: prices(env),
    dailyBudgetTokens: dailyBudgetTokens(env['GEMINI_DAILY_BUDGET_TOKENS']),
    dailyBudgetUsd: positiveNumber(env['GEMINI_DAILY_BUDGET_USD']),
    backupDir: env['BACKUP_DIR'] ?? `${serverRoot}data/backups`,
    backupKeep: nonNegativeInt(env['BACKUP_KEEP'], 7) || 7,
    backupIntervalHours: nonNegativeInt(env['BACKUP_INTERVAL_HOURS'], 24),
    autoAnalyzeMaxMinutes: nonNegativeInt(env['AUTO_ANALYZE_MAX_MINUTES'], 45) || 45,
    syncIntervalMs: nonNegativeInt(env['SYNC_INTERVAL_MINUTES'], 10) * 60_000 || 10 * 60_000,
    syncExportHours: Math.max(1, nonNegativeInt(env['SYNC_EXPORT_HOURS'], 3)),
  };
}

/**
 * Ceník z prostředí (USD za 1 M tokenů): PRICE_INPUT_USD_PER_M a PRICE_OUTPUT_USD_PER_M povinné,
 * PRICE_AUDIO_USD_PER_M (výchozí = vstup) a USD_CZK volitelné. Bez nich útrata jen v tokenech.
 */
export function prices(env: NodeJS.ProcessEnv): Prices | null {
  const num = (v: string | undefined) => {
    const n = v === undefined || v.trim() === '' ? NaN : Number(v.replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const inputPerM = num(env['PRICE_INPUT_USD_PER_M']);
  const outputPerM = num(env['PRICE_OUTPUT_USD_PER_M']);
  if (inputPerM === null || outputPerM === null) return null;
  return { inputPerM, outputPerM, audioPerM: num(env['PRICE_AUDIO_USD_PER_M']) ?? inputPerM, usdToCzk: num(env['USD_CZK']) };
}

function nonNegativeInt(value: string | undefined, fallback: number): number {
  const n = value === undefined || value.trim() === '' ? NaN : Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

function embeddingModel(value: string | undefined): string | null {
  const model = value?.trim() || 'gemini-embedding-001';
  return model === 'off' ? null : model;
}

/** Výchozí 0,2 (snímek po 5 s): řeč se slyší celá, obraz stačí na popis scén. „default“ = 1 snímek/s. */
function analysisFps(value: string | undefined): number | null {
  const v = value?.trim();
  if (!v) return 0.2;
  if (v === 'default') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 24 ? n : 0.2;
}

/** Výchozí „low“: zadání jsou jasná (shrnutí, třídění), hluboké přemýšlení jen prodražuje výstup. */
function geminiThinking(value: string | undefined): string | null {
  const v = value?.trim().toLowerCase();
  if (!v) return 'low';
  if (v === 'default') return null;
  return ['low', 'medium', 'high', 'xhigh'].includes(v) ? v : 'low';
}

/** Výchozí 2 mil. tokenů denně (≈ 10–20 plných analýz); „off“ nebo 0 = bez limitu. */
function dailyBudgetTokens(value: string | undefined): number | null {
  const v = value?.trim().toLowerCase();
  if (!v) return 2_000_000;
  if (v === 'off' || v === '0') return null;
  const n = Number(v.replaceAll('_', '').replaceAll(' ', ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 2_000_000;
}

function positiveNumber(value: string | undefined): number | null {
  const n = value === undefined || value.trim() === '' ? NaN : Number(value.replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}
