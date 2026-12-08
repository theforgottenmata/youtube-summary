-- Detaily videí z YouTube Data API (popis, štítky, kategorie) pro přesnější embedding obsahu videa.
create table video_details (
  video_id     uuid primary key references videos(id) on delete cascade,
  available    boolean not null,
  category_id  text,
  tags         jsonb not null default '[]',
  description  text,
  -- Vyčištěný text (kategorie, štítky, začátek popisu), který se přidává k názvu při výpočtu embeddingu.
  summary      text,
  fetched_at   timestamptz not null default now()
);
