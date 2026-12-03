-- Prototyp: import videa, analýza segmentů, ruční opravy a textové vyhledávání.
-- Psáno pro PostgreSQL, aby šlo schéma později přenést do Supabase (viz docs/ARCHITECTURE.md).

create extension if not exists unaccent;

-- unaccent() není IMMUTABLE; obal s pevným slovníkem jde použít ve výrazech a indexech.
create or replace function pke_unaccent(text) returns text
  language sql immutable parallel safe strict
  as $$ select public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- ---------------------------------------------------------------------------
-- Globální (sdílená) data o videu. Stejné video = stejné YouTube ID = jedna analýza.
-- ---------------------------------------------------------------------------
create table videos (
  id                       uuid primary key default gen_random_uuid(),
  youtube_id               text not null unique check (youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  source_url               text not null,
  title                    text,
  channel_name             text,
  thumbnail_url            text,
  current_analysis_run_id  uuid,
  created_at               timestamptz not null default now()
);

-- Jeden pokus o analýzu: stav, model, verze zadání, doba běhu, spotřeba a surová odpověď.
create table analysis_runs (
  id                 uuid primary key default gen_random_uuid(),
  video_id           uuid not null references videos(id) on delete cascade,
  status             text not null check (status in ('queued', 'running', 'succeeded', 'failed')),
  provider           text not null,
  model              text not null,
  model_version      text,
  prompt_version     text not null,
  response_shape     text,
  provider_state     text,
  started_at         timestamptz,
  finished_at        timestamptz,
  duration_ms        integer check (duration_ms >= 0),
  usage_metadata     jsonb,
  raw_response       jsonb,
  error_code         text,
  error_message      text,
  validation_issues  jsonb,
  created_at         timestamptz not null default now()
);

-- Nejvýš jeden rozběhnutý import na video: ochrana proti dvojímu zpracování.
create unique index analysis_runs_one_active_per_video
  on analysis_runs (video_id) where status in ('queued', 'running');
create index analysis_runs_video_created on analysis_runs (video_id, created_at desc);

alter table videos
  add constraint videos_current_analysis_run_fk
  foreign key (current_analysis_run_id) references analysis_runs(id) on delete set null;

-- Segmenty přesně tak, jak je vrátil model. Po uložení se nemění.
create table segments (
  id                uuid primary key default gen_random_uuid(),
  analysis_run_id   uuid not null references analysis_runs(id) on delete cascade,
  video_id          uuid not null references videos(id) on delete cascade,
  position          integer not null check (position >= 0),
  start_s           integer not null check (start_s >= 0),
  end_s             integer not null check (end_s > start_s),
  topic             text not null,
  insight           text not null,
  visual_evidence   text not null,
  unique (analysis_run_id, position)
);
create index segments_video on segments (video_id);

-- Ruční oprava: jen změněná pole. Původní hodnoty modelu zůstávají v `segments`.
create table segment_corrections (
  segment_id        uuid primary key references segments(id) on delete cascade,
  start_s           integer check (start_s >= 0),
  end_s             integer check (end_s >= 0),
  topic             text,
  insight           text,
  visual_evidence   text,
  corrected_at      timestamptz not null default now()
);

create view segments_effective as
select
  s.id,
  s.analysis_run_id,
  s.video_id,
  s.position,
  coalesce(c.start_s, s.start_s)                 as start_s,
  coalesce(c.end_s, s.end_s)                     as end_s,
  coalesce(c.topic, s.topic)                     as topic,
  coalesce(c.insight, s.insight)                 as insight,
  coalesce(c.visual_evidence, s.visual_evidence) as visual_evidence,
  (c.segment_id is not null)                     as corrected,
  c.corrected_at,
  s.start_s         as model_start_s,
  s.end_s           as model_end_s,
  s.topic           as model_topic,
  s.insight         as model_insight,
  s.visual_evidence as model_visual_evidence
from segments s
left join segment_corrections c on c.segment_id = s.id;

-- ---------------------------------------------------------------------------
-- Osobní data. V prototypu jeden lokální uživatel; v Supabase user_id -> auth.users + RLS.
-- ---------------------------------------------------------------------------
create table library_items (
  user_id   text not null,
  video_id  uuid not null references videos(id) on delete cascade,
  added_at  timestamptz not null default now(),
  primary key (user_id, video_id)
);
