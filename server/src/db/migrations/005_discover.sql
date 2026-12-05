-- Objevuj: embeddingy názvů videí z historie, profil zájmů a doporučení nových videí.

-- Embedding názvu a kanálu videa (i bez analýzy), z celé historie sledování.
create table video_embeddings (
  video_id      uuid primary key references videos(id) on delete cascade,
  model         text not null,
  content_hash  text not null,
  embedding     vector(768) not null,
  created_at    timestamptz not null default now()
);

create table interest_profiles (
  id           uuid primary key default gen_random_uuid(),
  user_id      text not null,
  model        text not null,
  videos_used  integer not null,
  labeled_by   text not null,
  created_at   timestamptz not null default now()
);
create index interest_profiles_user on interest_profiles (user_id, created_at desc);

create table interest_topics (
  id                 uuid primary key default gen_random_uuid(),
  profile_id         uuid not null references interest_profiles(id) on delete cascade,
  position           integer not null,
  label              text not null,
  queries            jsonb not null,
  -- Podíl na (vážené) historii a podíl na zhlédnutích za posledních 30 dní.
  weight             real not null,
  recent_share       real not null,
  video_count        integer not null,
  centroid           vector(768) not null,
  example_video_ids  jsonb not null
);

create table recommendations (
  id              uuid primary key default gen_random_uuid(),
  user_id         text not null,
  topic_id        uuid references interest_topics(id) on delete set null,
  youtube_id      text not null,
  title           text not null,
  channel_name    text,
  channel_id      text,
  description     text,
  published_at    timestamptz,
  duration_s      integer,
  view_count      bigint,
  thumbnail_url   text,
  score           real not null,
  -- Nejpodobnější video z historie („protože jsi viděl …“).
  reason_video_id uuid references videos(id) on delete set null,
  status          text not null default 'new' check (status in ('new', 'dismissed', 'opened')),
  created_at      timestamptz not null default now(),
  unique (user_id, youtube_id)
);
