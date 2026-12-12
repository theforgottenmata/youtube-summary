/**
 * Zálohy databáze z příkazové řádky. Server zálohuje sám (BACKUP_INTERVAL_HOURS); tohle je ruční cesta.
 *   npm run backup                    záloha hned (server nesmí běžet)
 *   npm run backup -- --list          seznam záloh
 *   npm run restore -- posledni       obnova z nejnovější zálohy (server nesmí běžet)
 *   npm run restore -- <soubor>       obnova z dané zálohy
 * Obnova současná data nemaže: přesune je vedle jako „…-pred-obnovou-<čas>“.
 */
import { loadConfig } from '../config.ts';
import { backupDatabase, listBackups, restoreDatabase } from '../db/backup.ts';
import { DatabaseLockedError, openDatabaseOrExit } from '../db/database.ts';

const config = loadConfig();
const args = process.argv.slice(2);
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

if (args[0] === 'restore') {
  const which = args[1];
  const backups = await listBackups(config.backupDir);
  const file = !which || which === 'posledni' ? backups[0]?.path : (backups.find((b) => b.file === which)?.path ?? which);
  if (!file) {
    console.error(`Žádná záloha ve ${config.backupDir}. Použití: npm run restore -- posledni | <soubor>`);
    process.exit(2);
  }
  try {
    const { previous, videos } = await restoreDatabase(file, config.dataDir);
    console.log(`Obnoveno z ${file}: ${videos} videí.`);
    if (previous) console.log(`Původní data jsou ve ${previous} (smaž je, až si budeš jistý).`);
  } catch (error) {
    if (error instanceof DatabaseLockedError) {
      console.error(error.message);
      process.exit(3);
    }
    throw error;
  }
} else if (args.includes('--list')) {
  const backups = await listBackups(config.backupDir);
  if (backups.length === 0) console.log(`Žádné zálohy ve ${config.backupDir}.`);
  for (const b of backups) console.log(`${b.file}  ${mb(b.bytes)}`);
} else {
  const db = await openDatabaseOrExit(config.dataDir);
  try {
    const info = await backupDatabase(db, config.backupDir, { keep: config.backupKeep });
    console.log(`Záloha: ${info.path} (${mb(info.bytes)}). Drží se posledních ${config.backupKeep}.`);
  } finally {
    await db.close();
  }
}
