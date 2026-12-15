-- „Neopakovat“: otázka (nebo všechny z videa) vyřazená uživatelem, ne naučená.
alter table recall_cards add column dismissed_at timestamptz;
