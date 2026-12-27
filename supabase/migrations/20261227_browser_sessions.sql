-- WP1 browser session ownership migration.
-- Safe to apply repeatedly. Apply this file (not the full legacy schema.sql).
create table if not exists public.browser_sessions (
  session_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'active'
    check (status in ('active', 'stopping', 'stopped', 'cleanup_failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ended_at timestamptz
);

-- Refuse to rewrite the status constraint while legacy rows still use `ended`.
-- Resolve these records deliberately before rerunning this migration.
do $$
begin
  if exists (
    select 1 from public.browser_sessions where status = 'ended'
  ) then
    raise exception 'WP1 migration blocked: browser_sessions contains status=ended rows. Review and reconcile them before applying this migration.';
  end if;
end
$$;

-- Upgrade the earlier WP1 status constraint if the first migration was applied.
alter table public.browser_sessions
  drop constraint if exists browser_sessions_status_check;
alter table public.browser_sessions
  add constraint browser_sessions_status_check
  check (status in ('active', 'stopping', 'stopped', 'cleanup_failed'));

create index if not exists browser_sessions_user_status
  on public.browser_sessions (user_id, status, created_at);

alter table public.browser_sessions enable row level security;

drop policy if exists browser_sessions_own_rows on public.browser_sessions;
create policy browser_sessions_own_rows
  on public.browser_sessions
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select, insert, update on public.browser_sessions to authenticated;
