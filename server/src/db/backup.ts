import { mkdir, readdir, rename, rm, stat, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import { acquireLock, openDatabase } from './database.ts';

/**
 * Zálohy databáze: konzistentní snímek celé PGlite (dumpDataDir, i za běhu serveru) do
 * `zaloha-YYYY-MM-DD_HHMM.tar.gz`. Nejstarší nad počet `keep` se mažou.
 */
const PREFIX = 'zaloha-';
const SUFFIX = '.tar.gz';

const pad = (n: number) => String(n).padStart(2, '0');
function stamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export interface BackupInfo {
  file: string;
  path: string;
  bytes: number;
  createdAt: Date;
}

export async function listBackups(dir: string): Promise<BackupInfo[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: BackupInfo[] = [];
  for (const file of names.filter((n) => n.startsWith(PREFIX) && n.endsWith(SUFFIX))) {
    const s = await stat(join(dir, file));
    out.push({ file, path: join(dir, file), bytes: s.size, createdAt: s.mtime });
  }
  // Nejnovější první (název obsahuje čas, mtime je pojistka).
  return out.sort((a, b) => b.file.localeCompare(a.file) || b.createdAt.getTime() - a.createdAt.getTime());
}

/** Zálohuje otevřenou databázi; zápis přes dočasný soubor, ať nevznikne useknutá záloha. */
export async function backupDatabase(db: PGlite, dir: string, options: { keep?: number; now?: Date } = {}): Promise<BackupInfo> {
  await mkdir(dir, { recursive: true });
  const now = options.now ?? new Date();
  let file = `${PREFIX}${stamp(now)}${SUFFIX}`;
  // Dvě zálohy ve stejné minutě: druhá dostane pořadí.
  for (let i = 2; (await listBackups(dir)).some((b) => b.file === file); i++) file = `${PREFIX}${stamp(now)}-${i}${SUFFIX}`;
  const blob = await db.dumpDataDir('gzip');
  const target = join(dir, file);
  const tmp = `${target}.part`;
  await writeFile(tmp, Buffer.from(await blob.arrayBuffer()));
  await rename(tmp, target);
  const keep = Math.max(1, options.keep ?? 7);
  for (const old of (await listBackups(dir)).slice(keep)) await rm(old.path, { force: true });
  const s = await stat(target);
  return { file, path: target, bytes: s.size, createdAt: now };
}

/**
 * Obnova ze zálohy (server musí být zastavený). Současná data se nemažou: přesunou se vedle
 * jako `<dataDir>-pred-obnovou-<čas>`, aby šlo obnovu vrátit.
 */
export async function restoreDatabase(backupFile: string, dataDir: string, now = new Date()): Promise<{ previous: string | null; videos: number }> {
  const base = dataDir.replace(/\/+$/, '');
  const blob = new Blob([await readFile(backupFile)]);
  const release = await acquireLock(`${base}.lock`);
  let previous: string | null = null;
  try {
    try {
      await stat(base);
      previous = `${base}-pred-obnovou-${stamp(now)}`;
      await rename(base, previous);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const restored = await PGlite.create({ dataDir: base, loadDataDir: blob, extensions: { unaccent, vector } });
    await restored.close();
  } finally {
    release();
  }
  // Kontrola: otevřít běžnou cestou (zámek, migrace) a spočítat videa.
  const db = await openDatabase(base);
  try {
    const { rows } = await db.query<{ n: number }>('select count(*)::int as n from videos');
    return { previous, videos: rows[0]?.n ?? 0 };
  } finally {
    await db.close();
  }
}

/** Plánovač: při startu záloha, pokud poslední je starší než interval; pak kontrola každou hodinu. */
export class BackupScheduler {
  readonly #db: PGlite;
  readonly #dir: string;
  readonly #keep: number;
  readonly #intervalMs: number;
  readonly #log: (message: string, details?: Record<string, unknown>) => void;
  #timer: NodeJS.Timeout | null = null;
  #running: Promise<BackupInfo | null> | null = null;
  lastError: string | null = null;

  constructor(options: {
    db: PGlite;
    dir: string;
    keep: number;
    intervalHours: number;
    log?: (message: string, details?: Record<string, unknown>) => void;
  }) {
    this.#db = options.db;
    this.#dir = options.dir;
    this.#keep = options.keep;
    this.#intervalMs = options.intervalHours * 3_600_000;
    this.#log = options.log ?? (() => {});
  }

  start(): void {
    if (this.#intervalMs <= 0 || this.#timer) return;
    void this.runIfDue();
    this.#timer = setInterval(() => void this.runIfDue(), 3_600_000);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** Záloha, pokud je poslední starší než interval. Souběžná volání sdílí jeden běh. */
  runIfDue(now = new Date()): Promise<BackupInfo | null> {
    if (this.#running) return this.#running;
    this.#running = (async () => {
      try {
        const last = (await listBackups(this.#dir))[0];
        if (last && now.getTime() - last.createdAt.getTime() < this.#intervalMs) return null;
        const info = await backupDatabase(this.#db, this.#dir, { keep: this.#keep, now });
        this.lastError = null;
        this.#log('Záloha databáze hotová', { file: info.file, mb: Math.round(info.bytes / 1e5) / 10 });
        return info;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.#log('Záloha databáze selhala', { error: this.lastError });
        return null;
      }
    })().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }
}
