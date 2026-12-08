-- Podtémata: větší téma se při přepočtu rozdělí na užší okruhy (mapa témat, filtr videí).
create table overview_subtopics (
  id                uuid primary key default gen_random_uuid(),
  topic_id          uuid not null references overview_topics(id) on delete cascade,
  position          int not null,
  label             text not null,
  video_count       int not null,
  watch_count       int not null,
  share             real not null,   -- podíl na zhlédnutích nadřazeného tématu
  centroid          vector(768) not null,
  example_video_ids jsonb not null
);
create index overview_subtopics_topic on overview_subtopics (topic_id, position);

alter table overview_topic_videos add column subtopic_id uuid references overview_subtopics(id) on delete set null;
