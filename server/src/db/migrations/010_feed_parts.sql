-- Rozpad skóre (zájem, kanál, čerstvost, kvalita, zpětná vazba) pro ladění a vysvětlení pořadí.
alter table feed_items add column score_parts jsonb;
