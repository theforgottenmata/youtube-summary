-- Zápisky k videím a otázky nad knihovnou.

-- Zápisek patří k jedné analýze (sdílený mezi uživateli stejně jako segmenty).
create table video_notes (
  id               uuid primary key default gen_random_uuid(),
  analysis_run_id  uuid not null unique references analysis_runs(id) on delete cascade,
  video_id         uuid not null references videos(id) on delete cascade,
  -- analysis = vznikl spolu s analýzou videa; segments = dopočítán z uložených segmentů.
  source           text not null check (source in ('analysis', 'segments')),
  summary          text not null,
  takeaways        jsonb not null,
  actions          jsonb not null,
  facts            jsonb not null,
  terms            jsonb not null,
  model            text not null,
  prompt_version   text not null,
  usage_metadata   jsonb,
  created_at       timestamptz not null default now()
);
create index video_notes_video on video_notes (video_id);

create table asks (
  id              uuid primary key default gen_random_uuid(),
  user_id         text not null,
  question        text not null,
  answer          text not null,
  coverage        text not null check (coverage in ('full', 'partial', 'none')),
  disagreements   jsonb not null default '[]',
  -- Snímek zdrojů v době odpovědi (číslo [n] → segment, video, čas).
  sources         jsonb not null,
  model           text,
  usage_metadata  jsonb,
  created_at      timestamptz not null default now()
);
create index asks_user on asks (user_id, created_at desc);
