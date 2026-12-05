-- Připojení účtu Google (Data Portability API) a automatická synchronizace historie.

create table google_connections (
  user_id                  text primary key,
  -- Tokeny jsou zašifrované (AES-256-GCM), klíč je mimo databázi (viz src/google/token-crypto.ts).
  refresh_token_enc        text,
  access_token_enc         text,
  access_token_expires_at  timestamptz,
  scope                    text,
  -- Typ přístupu, jak ho vrátil první export: ACCESS_TYPE_ONE_TIME | ACCESS_TYPE_TIME_BASED.
  access_type              text,
  status                   text not null check (status in ('connected', 'needs_reconnect')),
  connected_at             timestamptz not null default now(),
  -- Automaticky se analyzují jen videa zhlédnutá od tohoto okamžiku (ne stará historie).
  analyze_from             timestamptz not null,
  -- Konec posledního úspěšného exportu; další export začíná od něj.
  last_export_time         timestamptz,
  last_sync_at             timestamptz,
  next_sync_at             timestamptz,
  last_error               text,
  updated_at               timestamptz not null default now()
);

create table portability_jobs (
  id                 uuid primary key default gen_random_uuid(),
  user_id            text not null,
  archive_job_id     text not null,
  state              text not null,
  start_time         timestamptz,
  export_time        timestamptz,
  history_import_id  uuid references history_imports(id) on delete set null,
  error              text,
  created_at         timestamptz not null default now(),
  finished_at        timestamptz
);
create index portability_jobs_user on portability_jobs (user_id, created_at desc);

-- Kdo analýzu spustil: uživatel tlačítkem, automatika po synchronizaci historie, nebo
-- rozšíření prohlížeče během sledování (live). Automatické a live běhy sdílí denní limit.
alter table analysis_runs add column trigger text not null default 'manual'
  check (trigger in ('manual', 'auto', 'live'));
create index analysis_runs_auto_created on analysis_runs (created_at) where trigger <> 'manual';

alter table history_imports drop constraint history_imports_source_check;
alter table history_imports add constraint history_imports_source_check
  check (source in ('takeout', 'portability'));
