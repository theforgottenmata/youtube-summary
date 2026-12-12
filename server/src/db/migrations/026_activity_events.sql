-- Záznam vlastního používání (jen lokálně): otevřené stránky, výběr k analýze, odpovědi
-- na otázky, stav bodů „vyzkoušej“. Slouží k vyhodnocení, jestli a jak se aplikace používá.
create table activity_events (
  id          bigserial primary key,
  user_id     text not null,
  created_at  timestamptz not null default now(),
  kind        text not null,
  detail      jsonb not null default '{}'
);
create index activity_events_user_created on activity_events (user_id, created_at);
