-- Druh tématu: vzdělávací (učí dovednost, znalosti, zdraví, tvorbu) nebo zábava a relax.
alter table overview_topics add column kind text check (kind in ('learn', 'fun'));
-- Video ve feedu patří k vzdělávacímu tématu (feed drží aspoň každé třetí takové).
alter table feed_items add column learning boolean not null default false;
