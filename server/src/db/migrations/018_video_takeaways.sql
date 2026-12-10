-- Levný přínos z popisu: jedna věta k videu z názvu a popisu na YouTube (bez analýzy videa).
-- Sdílené k videu (popis je pro všechny stejný). text = null: popis nic věcného neříká.
create table video_takeaways (
  video_id        uuid primary key references videos(id) on delete cascade,
  text            text,
  source          text not null default 'description' check (source in ('description')),
  -- md5 názvu a popisu, ze kterých věta vznikla (změna popisu → nová věta).
  input_hash      text not null,
  model           text not null,
  prompt_version  text not null,
  created_at      timestamptz not null default now()
);
