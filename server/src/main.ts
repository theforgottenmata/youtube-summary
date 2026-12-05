import { loadConfig } from './config.ts';
import { openDatabase } from './db/database.ts';
import { Repository } from './db/repository.ts';
import { GeminiClient } from './gemini/client.ts';
import { createApp } from './http/app.ts';
import { ImportService } from './import/import-service.ts';
import { OEmbedMetadataFetcher } from './import/metadata.ts';
import { GoogleOAuth } from './google/oauth.ts';
import { PortabilityClient } from './google/portability.ts';
import { TokenCipher } from './google/token-crypto.ts';
import { GoogleSyncService } from './sync/google-sync.ts';
import { LiveWatchService } from './live/live-watch.ts';

const config = loadConfig();
const db = await openDatabase(config.dataDir);
const repository = new Repository(db);

const interrupted = await repository.failInterruptedRuns();
if (interrupted > 0) console.warn(`Označeno ${interrupted} přerušených běhů analýzy jako neúspěšné.`);

const analyzer = config.geminiApiKey
  ? new GeminiClient({
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      ...(config.geminiBaseUrl ? { baseUrl: config.geminiBaseUrl } : {}),
    })
  : null;
if (!analyzer) console.warn('GEMINI_API_KEY není nastaven: knihovna a vyhledávání fungují, nový import ne.');

const service = new ImportService({
  repository,
  analyzer,
  metadata: new OEmbedMetadataFetcher(),
  log: (message, details) => console.log(`[import] ${message}`, details ? JSON.stringify(details) : ''),
});

const sync =
  config.googleClientId && config.googleClientSecret
    ? new GoogleSyncService({
        repository,
        service,
        oauth: new GoogleOAuth({
          clientId: config.googleClientId,
          clientSecret: config.googleClientSecret,
          redirectUri: config.googleRedirectUri,
        }),
        portability: new PortabilityClient(),
        cipher: await TokenCipher.load({ envKey: config.tokenEncryptionKey, keyFile: config.tokenKeyFile }),
        dailyLimit: config.autoAnalyzeDailyLimit,
        log: (message, details) => console.log(`[google] ${message}`, details ? JSON.stringify(details) : ''),
      })
    : null;
if (!sync) console.warn('GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET nejsou nastavené: připojení účtu YouTube je vypnuté.');

const server = createApp({
  service,
  repository,
  sync,
  live: new LiveWatchService({ repository, service, dailyLimit: config.autoAnalyzeDailyLimit }),
  userId: config.userId,
  model: analyzer?.model ?? null,
  staticDir: config.staticDir,
});

// Plánovač: kontrola exportu a automatická analýza nových videí. Neběží souběžně sám se sebou.
let syncTimer: NodeJS.Timeout | null = null;
if (sync) {
  let ticking = false;
  const tick = () => {
    if (ticking) return;
    ticking = true;
    void sync.tick().finally(() => (ticking = false));
  };
  setTimeout(tick, 5_000).unref();
  syncTimer = setInterval(tick, config.syncIntervalMs);
  syncTimer.unref();
}

server.listen(config.port, config.host, () => {
  console.log(`Server běží na http://${config.host}:${config.port} (data: ${config.dataDir})`);
});

// Rozběhnuté analýzy se nečekají (mohou trvat minuty); po startu se označí jako INTERRUPTED.
async function shutdown(): Promise<void> {
  if (syncTimer) clearInterval(syncTimer);
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
