-- Sprint Command — Supabase schema (plan Sections 4–5)
-- Run this in the Supabase SQL editor once per project.

-- ── Tables ────────────────────────────────────────────────────────────────
create table if not exists task_completion (
  user_id    uuid not null references auth.users on delete cascade,
  task_id    text not null,
  done       boolean not null default false,
  done_at    timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, task_id)
);

create table if not exists touches (
  id         uuid primary key,
  user_id    uuid not null references auth.users on delete cascade,
  date       date not null,
  channel    text not null,
  target     text,
  observation text,
  sent       boolean not null default false,
  reply      boolean not null default false,
  hired      boolean not null default false,
  amount     numeric,
  received   boolean not null default false,
  status     text not null default 'sent',
  notes      text,
  updated_at timestamptz not null default now()
);

create table if not exists money (
  id            uuid primary key,
  user_id       uuid not null references auth.users on delete cascade,
  job           text not null,
  platform      text not null,
  gross         numeric not null,
  fee_pct       numeric not null default 0,
  net           numeric not null default 0,
  delivered_date date,
  received_date  date,
  status        text not null default 'conversation',
  notes         text,
  updated_at    timestamptz not null default now()
);

create table if not exists rituals (
  week            integer not null,
  user_id         uuid not null references auth.users on delete cascade,
  touches_count   integer not null default 0,
  replies_count   integer not null default 0,
  hires_count     integer not null default 0,
  received_total  numeric not null default 0,
  worked_most     text,
  wasted_most     text,
  next_channel_mix text,
  updated_at      timestamptz not null default now(),
  primary key (user_id, week)
);

create table if not exists evidence (
  id          uuid primary key,
  user_id     uuid not null references auth.users on delete cascade,
  day_n       integer not null,
  task_id     text,
  slot_id     text not null,
  filename    text not null,
  target_path text not null,
  storage_path text,
  size        bigint,
  mime        text,
  mode        text not null default 'queue',
  filed       boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists settings (
  user_id           uuid primary key references auth.users on delete cascade,
  clearance         boolean not null default false,
  clearance_date    date,
  scenario          text not null default 'B',
  muted             boolean not null default false,
  folder_root_name  text not null default 'sprint',
  folder_map        jsonb not null default '{}'::jsonb,
  updated_at        timestamptz not null default now()
);

create index if not exists touches_user_date on touches (user_id, date);
create index if not exists money_user_status on money (user_id, status);
create index if not exists evidence_user_day on evidence (user_id, day_n);

-- ── RLS: single user, own rows only ───────────────────────────────────────
alter table task_completion enable row level security;
alter table touches enable row level security;
alter table money enable row level security;
alter table rituals enable row level security;
alter table evidence enable row level security;
alter table settings enable row level security;

create policy "own rows" on task_completion for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows" on touches        for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows" on money          for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows" on rituals        for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows" on evidence       for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows" on settings       for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ── Storage bucket ────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public)
values ('evidence', 'evidence', false)
on conflict (id) do nothing;

create policy "evidence own folder read" on storage.objects
  for select using (bucket_id = 'evidence' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "evidence own folder write" on storage.objects
  for insert with check (bucket_id = 'evidence' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "evidence own folder update" on storage.objects
  for update using (bucket_id = 'evidence' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "evidence own folder delete" on storage.objects
  for delete using (bucket_id = 'evidence' and (storage.foldername(name))[1] = auth.uid()::text);

-- ── Realtime ──────────────────────────────────────────────────────────────
alter publication supabase_realtime add table task_completion;
alter publication supabase_realtime add table touches;
alter publication supabase_realtime add table money;
alter publication supabase_realtime add table rituals;
alter publication supabase_realtime add table evidence;
alter publication supabase_realtime add table settings;

-- ── Single account ────────────────────────────────────────────────────────
-- Create your one account in Authentication → Users → Add user (email + password),
-- then sign in from Coach → Supabase (or let the app use the anon key with that session).

-- ── Guides: per-day walkthroughs (1.2.0) ──────────────────────────────────
create table if not exists guides (
  user_id    uuid not null references auth.users on delete cascade,
  day_n      integer not null,
  title      text not null default '',
  raw        text not null default '',
  sections   jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, day_n)
);

alter table guides enable row level security;
create policy "own rows" on guides for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create index if not exists guides_user_day on guides (user_id, day_n);
alter publication supabase_realtime add table guides;


-- ── Hosted browser session ownership (WP1) ───────────────────────────────
-- The browser service uses the signed-in user's JWT; RLS is the ownership boundary.
create table if not exists public.browser_sessions (
  session_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'active'
    check (status in ('active', 'stopping', 'ended', 'cleanup_failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ended_at timestamptz
);

create index if not exists browser_sessions_user_status
  on public.browser_sessions (user_id, status, created_at);

alter table public.browser_sessions enable row level security;

drop policy if exists "browser_sessions_own_rows" on public.browser_sessions;
create policy "browser_sessions_own_rows"
  on public.browser_sessions
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select, insert, update on public.browser_sessions to authenticated;
