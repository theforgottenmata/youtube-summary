import { readdir, readFile, mkdir, writeFile, unlink } from 'node:fs/promises';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';

const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations/', import.meta.url));

/**
 * Otevře vestavěný PostgreSQL (PGlite). `dataDir` = složka pro trvalé uložení,
 * `null` = jen v paměti (testy).
 */
export async function openDatabase(dataDir: string | null): Promise<PGlite> {
  let release = () => {};
  if (dataDir) {
    await mkdir(dataDir, { recursive: true });
    release = await acquireLock(`${dataDir.replace(/\/+$/, '')}.lock`);
  }
  let db: PGlite;
  try {
    db = await PGlite.create({
      ...(dataDir ? { dataDir } : {}),
      extensions: { unaccent, vector },
    });
    await migrate(db);
  } catch (error) {
    release();
    throw error;
  }
  const close = db.close.bind(db);
  db.close = async () => {
    try {
      await close();
    } finally {
      release();
    }
  };
  return db;
}

export class DatabaseLockedError extends Error {
  readonly pid: number;
  constructor(lockFile: string, pid: number) {
    super(
      `Databázi už používá jiný proces (PID ${pid}). PGlite smí data otevřít jen jeden proces naráz, ` +
        `jinak se poškodí. Zastav server (Ctrl+C), nebo ten proces ukonči. ` +
        `Pokud žádný neběží, smaž soubor ${lockFile}.`,
    );
    this.name = 'DatabaseLockedError';
    this.pid = pid;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Zámek vedle složky s daty: obsahuje PID vlastníka. Zámek mrtvého procesu se převezme. */
export async function acquireLock(lockFile: string): Promise<() => void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(lockFile, String(process.pid), { flag: 'wx' });
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        process.off('exit', release);
        try {
          if (readFileSync(lockFile, 'utf8').trim() === String(process.pid)) unlinkSync(lockFile);
        } catch {
          // Zámek už neexistuje.
        }
      };
      process.on('exit', release);
      return release;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const pid = Number.parseInt((await readFile(lockFile, 'utf8').catch(() => '')).trim(), 10);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && isAlive(pid)) {
      throw new DatabaseLockedError(lockFile, pid);
    }
    await unlink(lockFile).catch(() => undefined);
  }
  throw new Error(`Zámek databáze ${lockFile} se nepodařilo získat.`);
}

async function migrate(db: PGlite): Promise<void> {
  await db.exec(`create table if not exists schema_migrations (
    version text primary key,
    applied_at timestamptz not null default now()
  )`);
  const applied = new Set(
    (await db.query<{ version: string }>('select version from schema_migrations')).rows.map((r) => r.version),
  );
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(new URL(file, `file://${MIGRATIONS_DIR}`), 'utf8');
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('insert into schema_migrations (version) values ($1)', [file]);
    });
  }
}

/** Pro server a CLI: při zamčené databázi srozumitelná hláška místo výpisu zásobníku. */
export async function openDatabaseOrExit(dataDir: string): Promise<PGlite> {
  try {
    return await openDatabase(dataDir);
  } catch (error) {
    if (error instanceof DatabaseLockedError) {
      console.error(error.message);
      process.exit(3);
    }
    throw error;
  }
}
