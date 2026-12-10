-- Datum vydání a počet zhlédnutí z YouTube (videos.list) pro seznam na stránce Dnes.
alter table video_details add column published_at timestamptz;
alter table video_details add column view_count bigint;
-- Jednorázově: detaily stažené dřív (i dnes) jsou bez data a zhlédnutí; aby je pojistka
-- „nejvýš jednou denně“ nezdržela. Znovu se stáhnou jen videa zhlédnutá za posledních 30 dní.
update video_details set fetched_at = '2000-01-01' where available;
