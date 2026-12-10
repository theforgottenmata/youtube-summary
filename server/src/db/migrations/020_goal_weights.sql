-- Cíle: čemu se chce uživatel věnovat víc (i když to zatím kvůli odkládání nesleduje).
-- Váha: 1 = zajímá mě, 2 = chci víc (dosavadní cíle), 3 = priorita.
alter table learning_goals add column weight smallint not null default 2 check (weight between 1 and 3);
-- Cíl přidaný tlačítkem u videa: embedding je průměr názvu cíle a obsahu videa.
alter table learning_goals add column source_video_id uuid references videos(id) on delete set null;
-- Název cíle zakódovaný jako dotaz (RETRIEVAL_QUERY). Krátký název jako dokument se od ostatních
-- textů skoro neliší (na skutečném feedu 10. 12. 2026 přebytek nad průměrem ~0); jako dotaz:
-- odpovídající videa 0,72–0,79, nesouvisející 0,57–0,60.
alter table learning_goals add column query_embedding vector(768);

-- Krok k cíli (nízký práh začátku): co uživatel s nabídnutým krátkým videem udělal.
-- started = pustil si ho; skipped = chce jiné video; snoozed = k tomuto cíli dnes nic.
create table goal_step_events (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null,
  goal_id     uuid not null references learning_goals(id) on delete cascade,
  youtube_id  text not null,
  action      text not null check (action in ('started', 'skipped', 'snoozed')),
  created_at  timestamptz not null default now()
);
create index goal_step_events_user on goal_step_events (user_id, goal_id, created_at desc);
