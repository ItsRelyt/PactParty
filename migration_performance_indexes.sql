-- Performance only. Additive, non-destructive; no data or behaviour changes.
-- Supabase's performance advisor flags these notification foreign keys as uncovered.
-- They are hit when pacts/sets are deleted (FK cascades) and when notifications are joined.
create index if not exists notifications_actor_id_idx on public.notifications (actor_id);
create index if not exists notifications_pact_id_idx on public.notifications (pact_id);
create index if not exists notifications_set_id_idx on public.notifications (set_id);
