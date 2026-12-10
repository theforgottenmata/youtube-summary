-- Učení cíle z hodnocení videí: 👍 = víc takových (i bez cíle v názvu), 👎 = takové ne.
-- Embedding a název se ukládají sem, aby cíl nezapomněl, až video z feedu po 60 dnech zmizí.
create table goal_video_feedback (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null,
  goal_id     uuid not null references learning_goals(id) on delete cascade,
  youtube_id  text not null,
  title       text not null,
  embedding   vector(768) not null,
  value       smallint not null check (value in (-1, 1)),
  created_at  timestamptz not null default now(),
  unique (goal_id, youtube_id)
);
create index goal_video_feedback_user on goal_video_feedback (user_id, goal_id);
