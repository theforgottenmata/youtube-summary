-- Co uživatel považuje za učení: ruční volba u tématu (přežije přepočet přehledu přes podobnost centroidu)
-- a vlastní vzdělávací cíle, které v historii zatím nejsou.
alter table overview_topics add column kind_manual boolean not null default false;

create table topic_kind_choices (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null,
  label       text not null,
  centroid    vector(768) not null,
  kind        text not null check (kind in ('learn', 'fun')),
  created_at  timestamptz not null default now()
);
create index topic_kind_choices_user on topic_kind_choices (user_id);

create table learning_goals (
  id               uuid primary key default gen_random_uuid(),
  user_id          text not null,
  label            text not null,
  embedding        vector(768),
  embedding_model  text,
  created_at       timestamptz not null default now(),
  unique (user_id, label)
);
