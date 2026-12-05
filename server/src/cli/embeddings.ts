/**
 * Embeddingy segmentů z příkazové řádky (server přitom nesmí běžet).
 *   npm run embeddings -- --check   ověří model se skutečným klíčem (2 krátké texty, zlomek centu)
 *   npm run embeddings              doplní chybějící embeddingy a vypíše stav
 */
import { loadConfig } from '../config.ts';
import { openDatabaseOrExit } from '../db/database.ts';
import { Repository } from '../db/repository.ts';
import { GeminiEmbedder } from '../gemini/embeddings.ts';
import { EmbeddingIndexer } from '../search/embedding-indexer.ts';

const config = loadConfig();
if (!config.geminiApiKey || !config.embeddingModel) {
  console.error('Chybí GEMINI_API_KEY, nebo je EMBEDDING_MODEL=off.');
  process.exit(2);
}
const embedder = new GeminiEmbedder({
  apiKey: config.geminiApiKey,
  model: config.embeddingModel,
  ...(config.geminiBaseUrl ? { baseUrl: config.geminiBaseUrl } : {}),
});

if (process.argv.includes('--check')) {
  try {
    const [a, b] = await embedder.embedDocuments(['Trénink prstů na hangboardu', 'Lezení: síla prstů a visy na liště']);
    const q = await embedder.embedQuery('jak posílit prsty na lezení');
    const cos = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i]!, 0);
    console.log(`Model ${embedder.model}: OK, ${a!.length} rozměrů.`);
    console.log(`Podobnost dotazu s texty: ${cos(q, a!).toFixed(3)} a ${cos(q, b!).toFixed(3)} (čím blíž 1, tím podobnější).`);
    process.exit(0);
  } catch (error) {
    console.error(`Model ${embedder.model} nefunguje: ${error instanceof Error ? error.message : String(error)}`);
    console.error('Zkus jiný model v EMBEDDING_MODEL (např. text-embedding-004).');
    process.exit(1);
  }
}

const db = await openDatabaseOrExit(config.dataDir);
const repository = new Repository(db);
const indexer = new EmbeddingIndexer({ repository, embedder });
const count = await indexer.runOnce();
const stats = await repository.embeddingStats(embedder.model);
console.log(`Doplněno ${count} embeddingů. Hotovo ${stats.embedded} z ${stats.total} segmentů.`);
await db.close();
