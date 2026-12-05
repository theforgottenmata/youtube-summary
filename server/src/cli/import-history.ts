/**
 * Import historie sledování z Google Takeout (HTML nebo JSON) do lokální databáze. Model se nevolá.
 *
 *   npm run import-history -- "/cesta/Takeout/YouTube a YouTube Music/historie/historie-sledování.html"
 *
 * Opakovaný import stejného souboru nic nezdvojí. Server při importu nesmí běžet
 * (PGlite pracuje s daty jen v jednom procesu).
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { loadConfig } from '../config.ts';
import { openDatabaseOrExit } from '../db/database.ts';
import { Repository } from '../db/repository.ts';
import { parseTakeoutText, TakeoutFormatError } from '../history/takeout.ts';

const file = process.argv[2];
if (!file) {
  console.error('Použití: npm run import-history -- <historie-sledování.html | .json>');
  process.exit(2);
}

let parsed;
try {
  parsed = parseTakeoutText(await readFile(file, 'utf8'));
} catch (error) {
  if (error instanceof TakeoutFormatError) {
    console.error(`${error.code}: ${error.message}`);
    process.exit(1);
  }
  throw error;
}

const config = loadConfig();
const db = await openDatabaseOrExit(config.dataDir);
const result = await new Repository(db).importWatchHistory(config.userId, basename(file), parsed);
await db.close();

console.log(`Záznamů v souboru: ${result.entries_total}`);
console.log(`Nová zhlédnutí: ${result.events_created} (už uložená: ${result.events_duplicate})`);
console.log(`Nová videa v knihovně: ${result.videos_new}`);
console.log(`Přeskočeno: odstraněná ${result.skipped_removed}, reklamy ${result.skipped_ads}, ostatní ${result.skipped_invalid}`);
if (result.first_watched_at && result.last_watched_at) {
  console.log(`Období: ${result.first_watched_at.toISOString()} – ${result.last_watched_at.toISOString()}`);
}
