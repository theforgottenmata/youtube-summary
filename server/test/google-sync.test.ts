import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '../src/db/database.ts';
import { Repository } from '../src/db/repository.ts';
import { GoogleOAuth } from '../src/google/oauth.ts';
import { extractActivityItems, PortabilityClient } from '../src/google/portability.ts';
import { TokenCipher } from '../src/google/token-crypto.ts';
import { ImportService } from '../src/import/import-service.ts';
import { GoogleSyncService } from '../src/sync/google-sync.ts';
import { fixture, StubAnalyzer } from './helpers.ts';

const USER = 'local';
const SCOPE = 'https://www.googleapis.com/auth/dataportability.myactivity.youtube';
let db: PGlite;
let repo: Repository;

before(async () => {
  db = await openDatabase(null);
  repo = new Repository(db);
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec(
    'truncate videos, library_items, analysis_runs, segments, segment_corrections, watch_events, history_imports, google_connections, portability_jobs cascade',
  );
});

function watched(id: string, time: string, title = `Video ${id}`) {
  return {
    header: 'YouTube',
    title: `Watched ${title}`,
    titleUrl: `https://www.youtube.com/watch?v=${id}`,
    subtitles: [{ name: 'Kanál', url: 'https://www.youtube.com/channel/UC1' }],
    time,
    products: ['YouTube'],
  };
}

/** Napodobenina Googlu: token endpoint, Data Portability API a stažení archivu. */
class FakeGoogle {
  calls: string[] = [];
  accessType = 'ACCESS_TYPE_TIME_BASED';
  archiveState = 'IN_PROGRESS';
  archive: Uint8Array = new Uint8Array();
  refreshError: string | null = null;
  initiateError: { status: string; code: number } | null = null;
  initiateBodies: any[] = [];

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    this.calls.push(`${method} ${url.replace(/\?.*/, '')}`);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    if (url === 'https://oauth2.googleapis.com/token') {
      const params = new URLSearchParams(String(init?.body));
      if (params.get('grant_type') === 'authorization_code') {
        assert.ok(params.get('code_verifier'), 'PKCE verifier se posílá');
        return json({ access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, scope: SCOPE });
      }
      if (this.refreshError) return json({ error: this.refreshError }, 400);
      return json({ access_token: 'at-2', expires_in: 3600, scope: SCOPE });
    }
    if (url === 'https://oauth2.googleapis.com/revoke') return new Response('', { status: 200 });
    if (url.endsWith('/portabilityArchive:initiate')) {
      if (this.initiateError) {
        return json({ error: { status: this.initiateError.status, message: 'nope' } }, this.initiateError.code);
      }
      this.initiateBodies.push(JSON.parse(String(init?.body)));
      return json({ archiveJobId: `job-${this.initiateBodies.length}`, accessType: this.accessType });
    }
    if (url.includes('/portabilityArchiveState')) {
      return json(
        this.archiveState === 'COMPLETE'
          ? { state: 'COMPLETE', urls: ['https://storage.example/archive.zip'], exportTime: '2026-12-06T10:00:00Z' }
          : { state: this.archiveState },
      );
    }
    if (url === 'https://storage.example/archive.zip') return new Response(Buffer.from(this.archive));
    throw new Error(`Neočekávané volání ${method} ${url}`);
  };
}

function setup(options: { dailyLimit?: number; now?: Date; exportIntervalHours?: number } = {}) {
  const google = new FakeGoogle();
  const clock = { now: options.now ?? new Date('2026-12-05T12:00:00Z') };
  const analyzer = new StubAnalyzer(fixture('api-generate-content.synthetic.json'));
  const service = new ImportService({ repository: repo, analyzer });
  const cipher = new TokenCipher(randomBytes(32));
  const oauth = new GoogleOAuth({
    clientId: 'client',
    clientSecret: 'secret',
    redirectUri: 'http://127.0.0.1:3000/api/google/callback',
    fetchImpl: google.fetch as typeof fetch,
  });
  const sync = new GoogleSyncService({
    repository: repo,
    service,
    oauth,
    portability: new PortabilityClient({ fetchImpl: google.fetch as typeof fetch }),
    cipher,
    dailyLimit: options.dailyLimit ?? 5,
    ...(options.exportIntervalHours ? { exportIntervalHours: options.exportIntervalHours } : {}),
    now: () => clock.now,
  });
  const connect = async () => {
    const state = new URL(sync.authorizationUrl()).searchParams.get('state')!;
    await sync.completeConnection(USER, 'auth-code', state);
  };
  return { google, clock, analyzer, service, sync, cipher, connect };
}

describe('připojení účtu Google', () => {
  test('autorizační adresa: správný rozsah, offline přístup a PKCE', () => {
    const { sync } = setup();
    const url = new URL(sync.authorizationUrl());
    assert.equal(url.searchParams.get('scope'), SCOPE);
    assert.equal(url.searchParams.get('access_type'), 'offline');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(url.searchParams.get('state'));
  });

  test('tokeny se ukládají zašifrované; cizí state se odmítne', async () => {
    const { sync, connect, cipher } = setup();
    await assert.rejects(sync.completeConnection(USER, 'code', 'cizi-state'), { code: 'INVALID_STATE' });
    await connect();
    const row = await repo.getGoogleConnection(USER);
    assert.equal(row?.status, 'connected');
    assert.ok(!row!.refresh_token_enc!.includes('rt-1'), 'refresh token není v DB v otevřené podobě');
    assert.equal(cipher.decrypt(row!.refresh_token_enc!), 'rt-1');
    assert.equal(row!.analyze_from.toISOString(), '2026-12-05T12:00:00.000Z');
  });

  test('export → import historie → automatická analýza jen nově zhlédnutých videí, do denního limitu', async () => {
    const { google, clock, analyzer, service, sync, connect } = setup({ dailyLimit: 2, exportIntervalHours: 24 });
    await connect();

    const first = await sync.sync(USER);
    assert.equal(first.action, 'export_started');
    assert.deepEqual(google.initiateBodies[0], { resources: ['myactivity.youtube'] }, 'první export bez startTime');

    google.archive = zipSync({
      'Portability/My Activity/YouTube/MyActivity.json': strToU8(
        JSON.stringify([
          watched('OLDVIDEO001', '2026-11-01T10:00:00Z'), // před připojením → neanalyzovat
          watched('NEWVIDEO001', '2026-12-05T13:00:00Z'),
          watched('NEWVIDEO002', '2026-12-05T14:00:00Z'),
          watched('NEWVIDEO003', '2026-12-05T15:00:00Z'),
          { header: 'YouTube', title: 'Searched for kočky', titleUrl: 'https://www.youtube.com/results?search_query=ko%C4%8Dky', time: '2026-12-05T15:30:00Z' },
        ]),
      ),
    });

    clock.now = new Date('2026-12-05T12:10:00Z');
    assert.equal((await sync.sync(USER)).action, 'export_pending');

    google.archiveState = 'COMPLETE';
    clock.now = new Date('2026-12-06T10:05:00Z');
    const done = await sync.sync(USER);
    assert.equal(done.action, 'imported');
    assert.equal(done.imported?.eventsCreated, 4);
    assert.equal(done.autoStarted, 2, 'denní limit 2');
    await service.whenIdle();
    assert.deepEqual(
      analyzer.calls.sort(),
      ['https://www.youtube.com/watch?v=NEWVIDEO002', 'https://www.youtube.com/watch?v=NEWVIDEO003'],
      'nejnovější první, stará historie ne',
    );

    const status = await sync.status(USER);
    assert.equal(status.autoRunsLast24h, 2);
    assert.equal(status.connection?.last_export_time?.toISOString(), '2026-12-06T10:00:00.000Z');

    // Za limitem se nic nespustí; po 24 h doběhne zbytek (ne staré video).
    clock.now = new Date('2026-12-06T10:30:00Z');
    assert.equal((await sync.sync(USER)).autoStarted, 0);
    // Běhy mají čas z databáze (skutečný), test běží na falešných hodinách: srovnat.
    await db.query(`update analysis_runs set created_at = '2026-12-06T10:05:00Z'`);
    clock.now = new Date('2026-12-07T10:30:00Z');
    google.archiveState = 'IN_PROGRESS';
    const next = await sync.sync(USER);
    assert.equal(next.action, 'export_started');
    assert.equal(google.initiateBodies[1].startTime, '2026-12-06T10:00:00.000Z', 'další export navazuje');
    assert.equal(next.autoStarted, 1);
    await service.whenIdle();
    assert.ok(!analyzer.calls.some((u) => u.includes('OLDVIDEO001')));
  });

  test('jednorázový přístup: historie se načte, pak je potřeba nové připojení', async () => {
    const { google, sync, connect } = setup();
    google.accessType = 'ACCESS_TYPE_ONE_TIME';
    await connect();
    await sync.sync(USER);
    google.archiveState = 'COMPLETE';
    google.archive = strToU8(JSON.stringify([watched('NEWVIDEO001', '2026-12-05T13:00:00Z')]));
    const done = await sync.sync(USER);
    assert.equal(done.action, 'imported');
    const row = await repo.getGoogleConnection(USER);
    assert.equal(row?.status, 'needs_reconnect');
    assert.match(row!.last_error!, /30 nebo 180 dní/);
  });

  test('odvolaný přístup (invalid_grant) → needs_reconnect; omezení počtu exportů → další pokus za 24 h', async () => {
    const a = setup();
    await a.connect();
    await repo.updateGoogleConnection(USER, { access_token_expires_at: new Date('2026-12-01T00:00:00Z') });
    a.google.refreshError = 'invalid_grant';
    assert.equal((await a.sync.sync(USER)).action, 'needs_reconnect');
    assert.equal((await repo.getGoogleConnection(USER))?.status, 'needs_reconnect');

    const b = setup();
    await b.connect();
    b.google.initiateError = { status: 'RESOURCE_EXHAUSTED', code: 429 };
    assert.equal((await b.sync.sync(USER)).action, 'error');
    const row = await repo.getGoogleConnection(USER);
    assert.equal(row?.next_sync_at?.toISOString(), '2026-12-06T12:00:00.000Z');
  });

  test('výchozí rozestup exportů 3 h (videa z jiného zařízení dřív než za den)', async () => {
    const { google, clock, sync, connect } = setup();
    await connect();
    assert.equal((await sync.sync(USER)).action, 'export_started');
    google.archiveState = 'COMPLETE';
    google.archive = strToU8(JSON.stringify([watched('NEWVIDEO001', '2026-12-05T11:00:00Z')]));
    clock.now = new Date('2026-12-05T12:10:00Z');
    assert.equal((await sync.sync(USER)).action, 'imported');
    clock.now = new Date('2026-12-05T14:30:00Z');
    assert.equal((await sync.sync(USER)).action, 'idle', 'za 2,5 h ještě ne');
    clock.now = new Date('2026-12-05T15:05:00Z');
    google.archiveState = 'IN_PROGRESS';
    assert.equal((await sync.sync(USER)).action, 'export_started', 'po 3 h další export');
  });

  test('opětovné připojení nemění okamžik, od kterého se analyzuje', async () => {
    const { clock, connect } = setup();
    await connect();
    clock.now = new Date('2026-12-20T00:00:00Z');
    await connect();
    assert.equal((await repo.getGoogleConnection(USER))?.analyze_from.toISOString(), '2026-12-05T12:00:00.000Z');
  });

  test('odpojení odvolá token a smaže připojení', async () => {
    const { google, sync, connect } = setup();
    await connect();
    await sync.disconnect(USER);
    assert.ok(google.calls.includes('POST https://oauth2.googleapis.com/revoke'));
    assert.equal(await repo.getGoogleConnection(USER), null);
  });
});

describe('obsah archivu', () => {
  test('ZIP s JSON i HTML historií; ostatní soubory se ignorují', () => {
    const html = `<div class="outer-cell x"><p class="mdl-typography--title">YouTube<br></p>
      <div class="content-cell mdl-typography--body-1">Zhlédli jste video <a href="https://www.youtube.com/watch?v=HTMLVIDEO01">Název</a><br>4. 12. 2026 12:39:01 SEČ<br></div></div>`;
    const zip = zipSync({
      'a/MyActivity.json': strToU8(JSON.stringify([watched('JSONVIDEO01', '2026-12-05T13:00:00Z')])),
      'a/MyActivity.html': strToU8(html),
      'a/readme.txt': strToU8('nic'),
      'a/other.json': strToU8('{"not":"array"}'),
    });
    const items = extractActivityItems(zip) as Array<{ titleUrl: string }>;
    assert.deepEqual(items.map((i) => i.titleUrl).sort(), [
      'https://www.youtube.com/watch?v=HTMLVIDEO01',
      'https://www.youtube.com/watch?v=JSONVIDEO01',
    ]);
  });
});
