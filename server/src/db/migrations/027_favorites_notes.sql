-- Osobní oblíbená videa a vlastní poznámky (volitelně s časem ve videu). Patří uživateli,
-- ne videu: jiný uživatel stejného videa je nevidí.
create table favorites (
  user_id     text not null,
  video_id    uuid not null references videos(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, video_id)
);

create table personal_notes (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null,
  video_id    uuid not null references videos(id) on delete cascade,
  text        text not null check (length(text) between 1 and 4000),
  start_s     int check (start_s >= 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index personal_notes_user_video on personal_notes (user_id, video_id, created_at);
