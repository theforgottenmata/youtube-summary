-- Embedding jen samotného poznatku segmentu (bez názvu videa, tématu a obrazu) pro detekci novosti.
-- Embedding v segment_embeddings nese hlavně „o čem video je“ (název, obraz), což je pro hledání
-- správně, ale pro „už jsem to slyšel“ ne: na skutečné knihovně (10. 12. 2026) měly i nesouvisející
-- segmenty podobnost ≥ 0,69. Samotný poznatek: stejné tvrzení 0,90–0,93, jiné téma 0,60–0,73.
create table segment_insight_embeddings (
  segment_id    uuid primary key references segments(id) on delete cascade,
  model         text not null,
  content_hash  text not null,
  embedding     vector(768) not null,
  created_at    timestamptz not null default now()
);
