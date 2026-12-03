import { loadConfig } from './config.ts';
import { openDatabase } from './db/database.ts';
import { Repository } from './db/repository.ts';
import { GeminiClient } from './gemini/client.ts';
import { createApp } from './http/app.ts';
import { ImportService } from './import/import-service.ts';
import { OEmbedMetadataFetcher } from './import/metadata.ts';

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

const server = createApp({
  service,
  repository,
  userId: config.userId,
  model: analyzer?.model ?? null,
  staticDir: config.staticDir,
});

server.listen(config.port, config.host, () => {
  console.log(`Server běží na http://${config.host}:${config.port} (data: ${config.dataDir})`);
});

// Rozběhnuté analýzy se nečekají (mohou trvat minuty); po startu se označí jako INTERRUPTED.
async function shutdown(): Promise<void> {
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
