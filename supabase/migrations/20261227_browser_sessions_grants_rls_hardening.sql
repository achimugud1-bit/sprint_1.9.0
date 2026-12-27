-- Match the live WP1 hardening migration applied to sprint-command.
-- Restrict policy evaluation to authenticated users and explicitly remove
-- table privileges from anon. Authenticated users need only registry CRUD
-- operations used by the browser service.
drop policy if exists browser_sessions_own_rows on public.browser_sessions;

create policy browser_sessions_own_rows
  on public.browser_sessions
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on table public.browser_sessions from anon;
revoke all on table public.browser_sessions from authenticated;

grant select, insert, update on table public.browser_sessions to authenticated;
