-- Dlouhodobý přehled: témata z celé historie sledování a znalostní karty z analyzovaných videí.
create table overview_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  model text not null,
  videos_used int not null,
  watches_used int not null,
  labeled_by text not null,
  first_watched_at timestamptz,
  last_watched_at timestamptz,
  created_at timestamptz not null default now()
);
create index overview_profiles_user on overview_profiles (user_id, created_at desc);

create table overview_topics (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references overview_profiles(id) on delete cascade,
  position int not null,
  label text not null,
  video_count int not null,
  watch_count int not null,
  share real not null,
  first_watched_at timestamptz,
  last_watched_at timestamptz,
  trend text not null check (trend in ('new', 'rising', 'steady', 'fading', 'dormant')),
  monthly jsonb not null,           -- {"2024-03": 12, ...}
  channels jsonb not null,          -- [{"name": "...", "count": 5}]
  centroid vector(768) not null,
  example_video_ids jsonb not null
);
create index overview_topics_profile on overview_topics (profile_id, position);

-- Příslušnost videí z knihovny k tématům (i analyzovaná videa mimo historii).
create table overview_topic_videos (
  topic_id uuid not null references overview_topics(id) on delete cascade,
  video_id uuid not null references videos(id) on delete cascade,
  similarity real not null,
  primary key (topic_id, video_id)
);
create index overview_topic_videos_video on overview_topic_videos (video_id);

-- Znalostní karta tématu. Přežívá přepočet témat: přenese se na nejpodobnější nové téma.
create table knowledge_cards (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  topic_id uuid references overview_topics(id) on delete set null,
  centroid vector(768) not null,
  label text not null,
  notes_hash text not null,
  notes_used int not null,
  overview text not null,
  principles jsonb not null,
  actions jsonb not null,
  disagreements jsonb not null,
  gaps jsonb not null,
  sources jsonb not null,
  model text not null,
  usage_metadata jsonb,
  created_at timestamptz not null default now()
);
create unique index knowledge_cards_topic on knowledge_cards (topic_id) where topic_id is not null;
create index knowledge_cards_user on knowledge_cards (user_id);
