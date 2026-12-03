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
  };
}
