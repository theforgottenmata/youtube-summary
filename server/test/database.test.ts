import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseLockedError, openDatabase } from '../src/db/database.ts';

test('zámek: druhé otevření stejných dat se odmítne, po zavření se uvolní; zámek mrtvého procesu se převezme', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pke-lock-'));
  const data = join(dir, 'pglite');
  try {
    const db = await openDatabase(data);
    assert.equal(await readFile(`${data}.lock`, 'utf8'), String(process.pid));

    // Jiný živý proces drží zámek → odmítnutí.
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)']);
    await db.close();
    assert.equal(existsSync(`${data}.lock`), false, 'po zavření se zámek uvolní');
    await writeFile(`${data}.lock`, String(child.pid));
    await assert.rejects(openDatabase(data), DatabaseLockedError);
    child.kill();
    await new Promise((r) => child.once('exit', r));

    // Proces skončil → zámek je opuštěný a převezme se.
    const again = await openDatabase(data);
    await again.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
