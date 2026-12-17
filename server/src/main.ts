import { Auth, MIN_PASSWORD_LENGTH } from './http/auth.ts';
import { loadConfig } from './config.ts';
import { openDatabaseOrExit } from './db/database.ts';
import { Repository } from './db/repository.ts';
import { GeminiClient } from './gemini/client.ts';
import { PersonalService } from './personal/personal-service.ts';
import { createApp } from './http/app.ts';
import { ImportService } from './import/import-service.ts';
import { OEmbedMetadataFetcher } from './import/metadata.ts';
import { GoogleOAuth } from './google/oauth.ts';
import { PortabilityClient } from './google/portability.ts';
import { TokenCipher } from './google/token-crypto.ts';
import { GoogleSyncService } from './sync/google-sync.ts';
import { LiveWatchService } from './live/live-watch.ts';
import { GeminiEmbedder } from './gemini/embeddings.ts';
import { EmbeddingIndexer } from './search/embedding-indexer.ts';
import { SearchService } from './search/search-service.ts';
import { DiscoverRepository } from './discover/discover-repository.ts';
import { DiscoverService } from './discover/discover-service.ts';
import { GeminiTopicLabeler } from './discover/labeler.ts';
import { YouTubeClient } from './discover/youtube.ts';
import { VideoDetailsFetcher } from './discover/video-details.ts';
import { NotesService } from './notes/notes-service.ts';
import { LearnRepository } from './learn/learn-repository.ts';
import { LearnService } from './learn/learn-service.ts';
import { TakeawayService } from './takeaways/takeaway-service.ts';
import { PreviewService } from './takeaways/preview-service.ts';
import { AskService } from './ask/ask-service.ts';
import { OverviewRepository } from './overview/overview-repository.ts';
import { ActivityLog } from './usage/activity.ts';
import { GeminiBudget } from './usage/budget.ts';
import { BackupScheduler } from './db/backup.ts';
import { AutoAnalysisPolicy } from './live/auto-policy.ts';
import { OverviewService } from './overview/overview-service.ts';
import { FeedRepository } from './feed/feed-repository.ts';
import { FeedService } from './feed/feed-service.ts';

const config = loadConfig();
const db = await openDatabaseOrExit(config.dataDir);
const repository = new Repository(db);

// Zálohy: snímek celé databáze při startu (je-li poslední starší než interval) a pak denně.
const backups = new BackupScheduler({
  db,
  dir: config.backupDir,
  keep: config.backupKeep,
  intervalHours: config.backupIntervalHours,
  log: (message, details) => console.log(`[zálohy] ${message}`, details ? JSON.stringify(details) : ''),
});
backups.start();

const interrupted = await repository.failInterruptedRuns();
if (interrupted > 0) console.warn(`Označeno ${interrupted} přerušených běhů analýzy jako neúspěšné.`);

// Denní strop útraty: hlídá každé volání modelu (analýzy, náhledy, řeč, otázky, karty…).
const budget = new GeminiBudget({
  db,
  limits: { dailyTokens: config.dailyBudgetTokens, dailyUsd: config.dailyBudgetUsd },
  prices: config.prices,
});
if (config.dailyBudgetUsd !== null && !config.prices) console.warn('GEMINI_DAILY_BUDGET_USD potřebuje ceník (PRICE_INPUT_USD_PER_M, PRICE_OUTPUT_USD_PER_M); hlídá se jen strop v tokenech.');

const analyzer = config.geminiApiKey
  ? new GeminiClient({
      budget,
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      analysisFps: config.analysisFps,
      thinkingLevel: config.geminiThinking,
      ...(config.geminiBaseUrl ? { baseUrl: config.geminiBaseUrl } : {}),
    })
  : null;
if (!analyzer) console.warn('GEMINI_API_KEY není nastaven: knihovna a vyhledávání fungují, nový import ne.');

const embedder =
  config.geminiApiKey && config.embeddingModel
    ? new GeminiEmbedder({
        apiKey: config.geminiApiKey,
        model: config.embeddingModel,
        ...(config.geminiBaseUrl ? { baseUrl: config.geminiBaseUrl } : {}),
      })
    : null;
const discoverRepository = new DiscoverRepository(db);
const youtube = config.youtubeApiKey
  ? new YouTubeClient({ apiKey: config.youtubeApiKey, ...(config.youtubeBaseUrl ? { baseUrl: config.youtubeBaseUrl } : {}) })
  : null;
const videoDetails = youtube
  ? new VideoDetailsFetcher({
      discover: discoverRepository,
      youtube,
      log: (message, details) => console.log(`[detaily] ${message}`, details ? JSON.stringify(details) : ''),
    })
  : null;
const indexer = embedder
  ? new EmbeddingIndexer({
      repository,
      embedder,
      discover: discoverRepository,
      details: videoDetails,
      // ~100 textů za 2,1 s ≈ 2 850 za minutu (pod minutovým limitem API).
      pauseMs: 2100,
      log: (message, details) => console.log(`[hledání] ${message}`, details ? JSON.stringify(details) : ''),
    })
  : null;

const notes = analyzer instanceof GeminiClient
  ? new NotesService({
      repository,
      client: analyzer,
      log: (message, details) => console.log(`[zápisky] ${message}`, details ? JSON.stringify(details) : ''),
    })
  : null;

// Otázky na opakování ze zápisků (levné textové volání jednou na zápisek; bez modelu z pojmů).
const learn = new LearnService({
  learn: new LearnRepository(db),
  client: analyzer instanceof GeminiClient ? analyzer : null,
  log: (message, details) => console.log(`[opakování] ${message}`, details ? JSON.stringify(details) : ''),
});

let overview: OverviewService | null = null;
const service = new ImportService({
  onSegmentsChanged: () => {
    indexer?.schedule();
    notes?.schedule();
    // Nový zápisek → karta tématu (po doplnění embeddingu názvu a zápisku).
    void Promise.all([indexer?.whenIdle(), notes?.whenIdle()]).then(() => overview?.scheduleCards(config.userId));
    void (notes?.whenIdle() ?? Promise.resolve()).then(() => learn.schedule());
  },
  repository,
  analyzer,
  metadata: new OEmbedMetadataFetcher(),
  log: (message, details) => console.log(`[import] ${message}`, details ? JSON.stringify(details) : ''),
});

const overviewRepository = new OverviewRepository(db);
// Automatická analýza jen u videí z témat, která jsou pro uživatele učení (šetří kredity).
const autoPolicy = new AutoAnalysisPolicy({ overview: overviewRepository, embedder, maxMinutes: config.autoAnalyzeMaxMinutes });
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
        exportIntervalHours: config.syncExportHours,
        policy: autoPolicy,
        onHistoryImported: () => indexer?.schedule(),
        log: (message, details) => console.log(`[google] ${message}`, details ? JSON.stringify(details) : ''),
      })
    : null;
if (!sync) console.warn('GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET nejsou nastavené: připojení účtu YouTube je vypnuté.');

if (!youtube) console.warn('YOUTUBE_API_KEY není nastaven: feed a doporučení nových videí jsou vypnuté.');
const discover = new DiscoverService({
  discover: discoverRepository,
  embedder,
  youtube,
  labeler: analyzer instanceof GeminiClient ? new GeminiTopicLabeler(analyzer) : null,
  windowDays: config.discoverWindowDays,
  indexError: () => indexer?.lastError ?? null,
  prepare: async () => {
    if (!indexer) return;
    indexer.schedule();
    await indexer.whenIdle();
  },
  log: (message, details) => console.log(`[objevuj] ${message}`, details ? JSON.stringify(details) : ''),
});

overview = new OverviewService({
  overview: overviewRepository,
  embeddingModel: embedder?.model ?? null,
  labeler: analyzer instanceof GeminiClient ? new GeminiTopicLabeler(analyzer) : null,
  client: analyzer instanceof GeminiClient ? analyzer : null,
  analyze: analyzer ? (userId, videoId) => service.analyze(userId, videoId, { trigger: 'manual' }) : null,
  progress: async (userId) => ({
    details: youtube ? await discoverRepository.videoDetailsStats(userId) : null,
    indexing: indexer?.running ?? false,
  }),
  prepare: async () => {
    if (!indexer) return;
    indexer.schedule();
    await indexer.whenIdle();
  },
  log: (message, details) => console.log(`[přehled] ${message}`, details ? JSON.stringify(details) : ''),
});

const feed = new FeedService({
  feed: new FeedRepository(db),
  overview: overviewRepository,
  discover: discoverRepository,
  youtube,
  embedder,
  client: analyzer instanceof GeminiClient ? analyzer : null,
  log: (message, details) => console.log(`[feed] ${message}`, details ? JSON.stringify(details) : ''),
});

const search = new SearchService({ repository, embedder });
// Bez hesla jen na tomto počítači: naslouchat jinde by data pustilo do sítě.
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
if (!config.appPassword && !loopback) {
  console.error(`HOST=${config.host} vyžaduje APP_PASSWORD (aspoň ${MIN_PASSWORD_LENGTH} znaků) v server/.env.`);
  process.exit(1);
}
const auth = config.appPassword ? new Auth(config.appPassword) : null;
if (auth) console.log('Přihlášení heslem je zapnuté (APP_PASSWORD).');

const server = createApp({
  db,
  personal: new PersonalService({ db, imports: service }),
  prices: config.prices,
  budget,
    activity: new ActivityLog(db),
  discover,
  feed,
  overview,
  ask: new AskService({ repository, search, client: analyzer instanceof GeminiClient ? analyzer : null }),
  onHistoryImported: () => indexer?.schedule(),
  service,
  repository,
  sync,
  search,
  learn,
  // Náhled před puštěním: z řeči videa, až na kliknutí (~2 tis. tokenů za minutu).
  previews: new PreviewService({
    db,
    client: analyzer instanceof GeminiClient ? analyzer : null,
    autoDaily: config.previewAutoDaily,
    log: (message, details) => console.log(`[náhled] ${message}`, details ? JSON.stringify(details) : ''),
  }),
  // Věta z popisu ke každému zhlédnutému videu: jedno textové volání na 15 videí.
  takeaways: new TakeawayService({
    db,
    client: analyzer instanceof GeminiClient ? analyzer : null,
    prepare: async () => videoDetails?.runOnce(),
    // Z řeči jen u témat učení, kde popis nic neříká (~2 tis. tokenů za minutu videa).
    speechDailyLimit: config.speechDailyLimit,
    speechMaxMinutes: config.autoAnalyzeMaxMinutes,
    log: (message, details) => console.log(`[z popisu] ${message}`, details ? JSON.stringify(details) : ''),
  }),
  live: new LiveWatchService({ repository, service, dailyLimit: config.autoAnalyzeDailyLimit, policy: autoPolicy }),
  userId: config.userId,
  model: analyzer?.model ?? null,
  staticDir: config.staticDir,
  auth,
});

// Embeddingy: doplnit stávající analýzy po startu a pak pravidelně (po chybě další pokus).
let indexTimer: NodeJS.Timeout | null = null;
notes?.schedule(); // zápisky ke starším analýzám
void (notes?.whenIdle() ?? Promise.resolve()).then(() => learn.schedule()); // otázky k zápiskům bez nich
if (indexer) {
  indexer.schedule();
  // Po doplnění embeddingů jednou denně obnovit profil zájmů a doporučení.
  indexTimer = setInterval(() => {
    indexer.schedule();
    void indexer
      .whenIdle()
      .then(() => discover.refreshIfStale(config.userId))
      .then(() => overview?.refreshIfStale(config.userId))
      .then(() => feed.refreshIfStale(config.userId));
  // (každých 10 min: doplnit embeddingy; profil se obnoví po nových zhlédnutích, max. po 6 h)
  }, 10 * 60_000);
  indexTimer.unref();
  // Přehled: po startu (a doplnění embeddingů a zápisků) přepočet, je-li potřeba, a karty.
  void Promise.all([indexer.whenIdle(), notes?.whenIdle()])
    .then(() => overview?.refreshIfStale(config.userId))
    .then(() => feed.refreshIfStale(config.userId));
}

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
  if (indexTimer) clearInterval(indexTimer);
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
