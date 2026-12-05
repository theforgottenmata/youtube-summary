-- Embeddingy segmentů pro hledání podle významu a podobná videa (pgvector).
create extension if not exists vector;

create table segment_embeddings (
  segment_id    uuid primary key references segments(id) on delete cascade,
  model         text not null,
  -- md5 textu, ze kterého embedding vznikl (název videa + platné hodnoty segmentu včetně opravy).
  content_hash  text not null,
  embedding     vector(768) not null,
  created_at    timestamptz not null default now()
);
create index segment_embeddings_hnsw on segment_embeddings using hnsw (embedding vector_cosine_ops);
