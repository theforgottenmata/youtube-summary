-- Import historie sledování (Google Takeout). Vše zde je osobní: patří jednomu uživateli.

create table history_imports (
  id                 uuid primary key default gen_random_uuid(),
  user_id            text not null,
  source             text not null check (source in ('takeout')),
  file_name          text,
  entries_total      integer not null,
  events_created     integer not null,
  events_duplicate   integer not null,
  videos_new         integer not null,
  skipped_removed    integer not null,
  skipped_ads        integer not null,
  skipped_invalid    integer not null,
  first_watched_at   timestamptz,
  last_watched_at    timestamptz,
  created_at         timestamptz not null default now()
);
create index history_imports_user on history_imports (user_id, created_at desc);

-- Jedno zhlédnutí. Stejný čas u stejného videa = duplicita (opakovaný import téhož exportu).
create table watch_events (
  id                 uuid primary key default gen_random_uuid(),
  user_id            text not null,
  video_id           uuid not null references videos(id) on delete cascade,
  watched_at         timestamptz not null,
  product            text,
  history_import_id  uuid references history_imports(id) on delete set null,
  unique (user_id, video_id, watched_at)
);
create index watch_events_user_time on watch_events (user_id, watched_at desc);

-- Autor z historie (Takeout uvádí jméno a odkaz kanálu).
alter table videos add column channel_url text;
