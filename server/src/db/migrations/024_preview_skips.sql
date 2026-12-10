-- Náhled v2: kde začíná podstata a části k přeskočení (úvod, sponzor, odbočka, závěr), aby
-- přehrávač začal tím důležitým a nezajímavé přeskočil. trigger: click = na kliknutí,
-- auto = připraveno dopředu pro krok k cíli (denní strop).
alter table video_previews add column main_start_s int;
alter table video_previews add column skips jsonb not null default '[]';
alter table video_previews add column trigger text not null default 'click' check (trigger in ('click', 'auto'));
