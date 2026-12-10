-- Délka videa z YouTube (contentDetails.duration): hranice pro automatické shrnutí z řeči.
alter table video_details add column duration_s int;

-- Přínos z řeči: když popis nic neříká a video je z tématu učení, model si video „poslechne“
-- (obraz skoro žádný). Nahradí prázdnou větu z popisu a přidá 3 hlavní myšlenky s časem.
alter table video_takeaways drop constraint video_takeaways_source_check;
alter table video_takeaways add constraint video_takeaways_source_check check (source in ('description', 'speech'));
alter table video_takeaways add column points jsonb not null default '[]';
alter table video_takeaways add column usage_metadata jsonb;
create index video_takeaways_speech_time on video_takeaways (created_at) where source = 'speech';
