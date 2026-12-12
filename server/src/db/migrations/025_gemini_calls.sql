-- Evidence každého volání modelu (generateContent) pro denní rozpočet: i volání, která svou
-- spotřebu jinde neukládají (pojmenování témat, věty z popisu, návrhy dotazů).
create table gemini_calls (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  model text not null,
  usage jsonb not null
);
create index gemini_calls_created on gemini_calls (created_at);
