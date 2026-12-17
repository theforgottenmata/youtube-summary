import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { ImportService } from '../src/import/import-service.ts';
import { createApp } from '../src/http/app.ts';
import { Auth } from '../src/http/auth.ts';

const PASSWORD = 'testovaci-heslo-123';
let db: PGlite;
let open: Server;
let locked: Server;
let openBase: string;
let lockedBase: string;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

before(async () => {
  db = await openDatabase(null);
  const repository = new Repository(db);
  const service = new ImportService({ repository, analyzer: null });
  const common = { service, repository, userId: 'local', model: null, staticDir: null };
  open = createApp(common);
  locked = createApp({ ...common, auth: new Auth(PASSWORD) });
  openBase = await listen(open);
  lockedBase = await listen(locked);
});
after(async () => {
  open.close();
  locked.close();
  await db.close();
});

test('bez hesla: místní požadavky projdou, požadavky přes proxy zvenku ne', async () => {
  assert.equal((await fetch(`${openBase}/api/library`)).status, 200);
  const status = await (await fetch(`${openBase}/api/auth/status`)).json();
  assert.deepEqual(status, { required: false, authenticated: true });

  for (const headers of [{ 'x-forwarded-for': '203.0.113.5' }, { forwarded: 'for=203.0.113.5' }, { 'tailscale-funnel-request': '?1' }]) {
    const res = await fetch(`${openBase}/api/library`, { headers });
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.equal(((await res.json()) as any).error.code, 'REMOTE_DISABLED');
  }
});

test('s heslem: API chce relaci, přihlášení vydá cookie i token pro rozšíření', async () => {
  const denied = await fetch(`${lockedBase}/api/library`);
  assert.equal(denied.status, 401);
  assert.equal(((await denied.json()) as any).error.code, 'AUTH_REQUIRED');
  assert.equal((await fetch(`${lockedBase}/api/health`)).status, 200, 'stav serveru je volný');
  assert.deepEqual(await (await fetch(`${lockedBase}/api/auth/status`)).json(), { required: true, authenticated: false });

  const wrong = await fetch(`${lockedBase}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'spatne' }),
  });
  assert.equal(wrong.status, 401);

  const ok = await fetch(`${lockedBase}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(ok.status, 200);
  const { token } = (await ok.json()) as { token: string };
  const cookie = ok.headers.get('set-cookie') ?? '';
  assert.match(cookie, /^ke_session=.+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);

  const viaCookie = await fetch(`${lockedBase}/api/library`, { headers: { cookie: cookie.split(';')[0]! } });
  assert.equal(viaCookie.status, 200);
  const viaBearer = await fetch(`${lockedBase}/api/library`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(viaBearer.status, 200);
  const remote = await fetch(`${lockedBase}/api/library`, { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.5' } });
  assert.equal(remote.status, 200, 's heslem smí i požadavky zvenku');

  const forged = await fetch(`${lockedBase}/api/library`, { headers: { authorization: `Bearer ${token.slice(0, -2)}xx` } });
  assert.equal(forged.status, 401);
});

test('relace: vyprší, změna hesla ji zneplatní, po 10 chybách se pokusy blokují', () => {
  let now = Date.UTC(2026, 0, 1);
  const auth = new Auth(PASSWORD, () => now);
  const { token, maxAgeS } = auth.issue();
  assert.equal(auth.verify(token), true);
  assert.equal(new Auth('jine-heslo-456789').verify(token), false);
  now += maxAgeS * 1000 + 1;
  assert.equal(auth.verify(token), false);

  assert.throws(() => new Auth('kratke'), /aspoň 12 znaků/);

  for (let i = 0; i < 9; i++) auth.recordFailure('203.0.113.5');
  assert.equal(auth.blocked('203.0.113.5'), false);
  auth.recordFailure('203.0.113.5');
  assert.equal(auth.blocked('203.0.113.5'), true);
  assert.equal(auth.blocked('198.51.100.7'), false, 'jiná adresa blokovaná není');
  now += 15 * 60_000 + 1;
  assert.equal(auth.blocked('203.0.113.5'), false, 'po 15 minutách se blok uvolní');
});
