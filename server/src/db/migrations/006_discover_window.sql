-- Profil zájmů z aktuálního sledování: za kolik posledních dní (null = celá historie).
alter table interest_profiles add column window_days integer;
