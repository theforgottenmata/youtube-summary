-- Nastavení feedu: jaký podíl má mít vzdělávací obsah (0 = jen zábava, 1 = jen učení).
create table feed_settings (
  user_id      text primary key,
  learn_share  real not null check (learn_share >= 0 and learn_share <= 1),
  updated_at   timestamptz not null default now()
);

-- Hledání na YouTube pro vzdělávací témata (dotazy navrhne model, střídají se).
create table feed_topic_queries (
  user_id           text not null,
  topic_label       text not null,
  query             text not null,
  last_searched_at  timestamptz,
  found             int not null default 0,
  created_at        timestamptz not null default now(),
  primary key (user_id, topic_label, query)
);
