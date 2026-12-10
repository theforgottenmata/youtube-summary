-- Učební smyčka nad zápisky: opakování (recall) a „vyzkoušej“ s návratem k výsledku.

-- Otázky k zápisku jsou sdílené (jako segmenty a zápisky): vznikají jednou za zápisek.
create table recall_question_sets (
  note_id         uuid primary key references video_notes(id) on delete cascade,
  -- model = otázky sestavil model; terms = záloha z pojmů zápisku (bez modelu nebo po chybě).
  source          text not null check (source in ('model', 'terms')),
  model           text,
  usage_metadata  jsonb,
  created_at      timestamptz not null default now()
);

create table recall_questions (
  id         uuid primary key default gen_random_uuid(),
  note_id    uuid not null references recall_question_sets(note_id) on delete cascade,
  position   int not null,
  question   text not null,
  answer     text not null,
  start_s    int,
  unique (note_id, position)
);

-- Osobní stav opakování (Leitnerovy přihrádky): kdy se otázka znovu ukáže.
create table recall_cards (
  id                uuid primary key default gen_random_uuid(),
  user_id           text not null,
  question_id       uuid not null references recall_questions(id) on delete cascade,
  box               int not null default 0,
  due_at            timestamptz not null,
  reviews           int not null default 0,
  lapses            int not null default 0,
  last_reviewed_at  timestamptz,
  retired           boolean not null default false,
  created_at        timestamptz not null default now(),
  unique (user_id, question_id)
);
create index recall_cards_due on recall_cards (user_id, due_at) where not retired;

-- Osobní stav bodů „Vyzkoušej“ ze zápisků. Text se bere ze zápisku (actions[position]).
create table action_items (
  id           uuid primary key default gen_random_uuid(),
  user_id      text not null,
  note_id      uuid not null references video_notes(id) on delete cascade,
  position     int not null,
  -- open = nabízí se; planned = „zkusím“; done = zkusil (s výsledkem); skipped = nezajímá
  status       text not null default 'open' check (status in ('open', 'planned', 'done', 'skipped')),
  planned_at   timestamptz,
  resolved_at  timestamptz,
  outcome      text,
  created_at   timestamptz not null default now(),
  unique (user_id, note_id, position)
);
create index action_items_user_status on action_items (user_id, status);
