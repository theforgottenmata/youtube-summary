/**
 * Uloží do knihovny výsledek, který už vznikl mimo aplikaci (např. přílohu z testu Gemini),
 * stejnou cestou jako běžný import: validace → uložení běhu → segmenty. Model se nevolá.
 *
 *   npm run import-result -- --url https://www.youtube.com/watch?v=KoTG-0_smTE \
 *     --file gemini-api-vysledek.json [--duration-ms 32000] [--model gemini-4-hydrogen] [--prompt-version external-test]
 *
 * Nevalidní výsledek (např. prázdné segmenty z dávky) se uloží jako neúspěšný běh s důvodem.
 */
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.ts';
import { openDatabaseOrExit } from '../db/database.ts';
import { Repository } from '../db/repository.ts';
import type { VideoAnalyzer } from '../gemini/client.ts';
import { ImportService } from '../import/import-service.ts';

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    file: { type: 'string' },
    model: { type: 'string', default: 'gemini-4-hydrogen' },
    'prompt-version': { type: 'string', default: 'external-test' },
    'duration-ms': { type: 'string' },
  },
});

if (!values.url || !values.file) {
  console.error('Použití: npm run import-result -- --url <YouTube URL> --file <výsledek.json> [--duration-ms N]');
  process.exit(2);
}

const raw: unknown = JSON.parse(await readFile(values.file, 'utf8'));
const recordedDurationMs = values['duration-ms'] ? Number(values['duration-ms']) : null;

// Hodiny se posunou jen o naměřenou dobu původního běhu (jinak 0 ms),
// aby čas čtení souboru nevypadal jako doba analýzy.
let clock = 0;

/** „Analyzátor“, který jen vrátí obsah souboru. */
const analyzer: VideoAnalyzer = {
  provider: 'google-gemini',
  model: values.model,
  promptVersion: values['prompt-version'],
  analyze: async () => {
    if (recordedDurationMs !== null) clock += recordedDurationMs;
    return raw;
  },
};

const config = loadConfig();
const db = await openDatabaseOrExit(config.dataDir);
const repository = new Repository(db);
const service = new ImportService({
  repository,
  analyzer,
  now: () => clock,
  log: (m, d) => console.log(`[import] ${m}`, d ? JSON.stringify(d) : ''),
});

const result = await service.requestImport(config.userId, values.url, { force: true });
await service.whenIdle();
const detail = await service.getVideoDetail(config.userId, result.video.id);
const run = detail.runs.find((r) => r.id === result.run.id);
console.log(`\nVideo ${detail.video.youtube_id}: běh ${run?.id} → ${run?.status}`);
if (run?.error_code) console.log(`  ${run.error_code}: ${run.error_message}`);
if (run?.status === 'succeeded') console.log(`  uloženo segmentů: ${detail.segments.length}`);
await db.close();
process.exit(run?.status === 'succeeded' ? 0 : 1);
