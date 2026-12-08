-- Kolik z videa uživatel opravdu viděl (hlásí rozšíření prohlížeče): signál pro doporučování.
create table watch_progress (
  user_id     text not null,
  video_id    uuid not null references videos(id) on delete cascade,
  watched_s   int not null check (watched_s >= 0),
  duration_s  int check (duration_s > 0),
  updated_at  timestamptz not null default now(),
  primary key (user_id, video_id)
);

-- Kanály z historie: přeložené ID (z @handle) a kdy se naposledy stahovala jejich nová videa.
create table feed_channels (
  user_id          text not null,
  channel_key      text not null,          -- UC… nebo @handle
  channel_id       text,                   -- UC… (po překladu)
  channel_name     text,
  last_fetched_at  timestamptz,
  error            text,
  primary key (user_id, channel_key)
);

create table feed_channel_blocks (
  user_id       text not null,
  channel_id    text not null,
  channel_name  text,
  created_at    timestamptz not null default now(),
  primary key (user_id, channel_id)
);

-- Kandidáti feedu s embeddingem a skóre.
create table feed_items (
  id             uuid primary key default gen_random_uuid(),
  user_id        text not null,
  youtube_id     text not null,
  source         text not null check (source in ('channel', 'topic', 'intent')),
  title          text not null,
  channel_name   text,
  channel_id     text,
  description    text,
  published_at   timestamptz,
  duration_s     int,
  view_count     bigint,
  like_count     bigint,
  thumbnail_url  text,
  embedding      vector(768),
  embedding_model text,
  score          real not null default 0,
  reasons        jsonb not null default '[]',
  status         text not null default 'new' check (status in ('new', 'opened', 'liked', 'dismissed')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (user_id, youtube_id)
);
create index feed_items_user_score on feed_items (user_id, status, score desc);

-- „Najdi mi video“: přání, plán hledání a výběr.
create table intent_searches (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null,
  request     text not null,
  plan        jsonb not null,
  picks       jsonb not null,
  note        text,
  model       text,
  quota_used  int not null default 0,
  created_at  timestamptz not null default now()
);
create index intent_searches_user on intent_searches (user_id, created_at desc);
