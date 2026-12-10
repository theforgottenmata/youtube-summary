-- Náhled před puštěním: o čem video je, hlavní body s časy a pojmy – z řeči videa (skoro bez
-- obrazu, ~2 tis. tokenů za minutu). Podle YouTube ID, protože video z feedu nemusí být v knihovně.
-- Sdílené (obsah videa je pro všechny stejný); vzniká až na kliknutí.
create table video_previews (
  youtube_id      text primary key check (youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  summary         text not null,
  points          jsonb not null default '[]',
  terms           jsonb not null default '[]',
  model           text not null,
  prompt_version  text not null,
  usage_metadata  jsonb,
  created_at      timestamptz not null default now()
);
