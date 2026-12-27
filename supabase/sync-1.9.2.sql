-- Run after schema.sql on a new project, or on its own for an existing Sprint Command project.
-- Nothing here removes existing sprint records. Keep the evidence bucket private.
begin;

-- Evidence uses text slot IDs (e.g. d01-t4-e1), scoped to the account.
do $$
begin
  if exists (
    select 1 from information_schema.columns where table_schema = 'public'
      and table_name = 'evidence' and column_name = 'id' and data_type <> 'text'
  ) then
    alter table public.evidence alter column id type text using id::text;
  end if;
  if exists (
    select 1 from pg_constraint
    where conrelid = 'public.evidence'::regclass and contype = 'p'
      and pg_get_constraintdef(oid) = 'PRIMARY KEY (id)'
  ) then
    alter table public.evidence drop constraint evidence_pkey;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.evidence'::regclass and contype = 'p') then
    alter table public.evidence add primary key (user_id, id);
  end if;
end $$;

-- Older projects may not have run the guide migration yet.
create table if not exists public.guides (
  user_id uuid not null references auth.users on delete cascade,
  day_n integer not null,
  title text not null default '',
  raw text not null default '',
  sections jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, day_n)
);
alter table public.guides enable row level security;
drop policy if exists "own rows" on public.guides;
create policy "own rows" on public.guides for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create table if not exists public.ai_chats (
  user_id uuid not null references auth.users on delete cascade,
  chat_id text not null,
  title text not null default 'New chat',
  pinned boolean not null default false,
  messages jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, chat_id)
);
alter table public.ai_chats enable row level security;
drop policy if exists "own rows" on public.ai_chats;
create policy "own rows" on public.ai_chats for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create table if not exists public.sync_tombstones (
  user_id uuid not null references auth.users on delete cascade,
  table_name text not null check (table_name in ('touches','money','evidence','ai_chats')),
  row_id text not null,
  updated_at timestamptz not null,
  primary key (user_id, table_name, row_id)
);
alter table public.sync_tombstones enable row level security;
drop policy if exists "own rows" on public.sync_tombstones;
create policy "own rows" on public.sync_tombstones for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.sync_tombstones from anon, authenticated;
grant select, insert, update on public.sync_tombstones to authenticated;
grant select, insert, update, delete on public.task_completion, public.touches, public.money,
  public.rituals, public.evidence, public.settings, public.guides, public.ai_chats to authenticated;
update storage.buckets set public = false where id = 'evidence' and public;

-- Ignore stale writes atomically even when two devices upload at the same time.
-- Upserts share a per-record lock with the delete RPC for the four deletable tables.
create or replace function public.sc_keep_latest() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  record_key text;
  deleted_at timestamptz;
begin
  if tg_op = 'UPDATE' then
    if new.updated_at < old.updated_at then return old; end if;
    if new.updated_at = old.updated_at and not (
      tg_table_name = 'evidence'
      and (to_jsonb(old) ->> 'storage_path') is null
      and (to_jsonb(new) ->> 'storage_path') is not null
      and (to_jsonb(new) - 'storage_path') = (to_jsonb(old) - 'storage_path')
    ) then return old; end if;
  end if;
  if tg_table_name in ('touches','money','evidence','ai_chats') then
    record_key := to_jsonb(new) ->> tg_argv[0];
    if tg_op = 'INSERT' then
      perform pg_advisory_xact_lock(hashtextextended(new.user_id::text || ':' || tg_table_name || ':' || record_key, 0));
    end if;
    select t.updated_at into deleted_at from public.sync_tombstones t
      where t.user_id = new.user_id and t.table_name = tg_table_name and t.row_id = record_key;
    if deleted_at >= new.updated_at then
      if tg_op = 'UPDATE' then return old; else return null; end if;
    end if;
  end if;
  return new;
end;
$$;

do $$
declare r record;
begin
  for r in select * from (values ('task_completion','task_id'), ('touches','id'), ('money','id'),
    ('rituals','week'), ('evidence','id'), ('settings','user_id'), ('guides','day_n'), ('ai_chats','chat_id')) as tables(table_name, row_key)
  loop
    execute format('drop trigger if exists sc_keep_latest on public.%I', r.table_name);
    execute format('create trigger sc_keep_latest before insert or update on public.%I for each row execute function public.sc_keep_latest(%L)', r.table_name, r.row_key);
  end loop;
end $$;

create or replace function public.sc_delete_row(p_table text, p_id text, p_updated_at timestamptz) returns void
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  owner_id uuid := auth.uid();
  key_column text;
  current_revision timestamptz;
begin
  if owner_id is null then raise exception 'Sign in is required'; end if;
  if p_table is null or p_table not in ('touches','money','evidence','ai_chats')
    or p_id is null or length(p_id) not between 1 and 256 or p_updated_at is null then
    raise exception 'Invalid delete request';
  end if;
  key_column := case when p_table = 'ai_chats' then 'chat_id' else 'id' end;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text || ':' || p_table || ':' || p_id, 0));
  execute format('select updated_at from public.%I where user_id = $1 and %I::text = $2 for update', p_table, key_column)
    into current_revision using owner_id, p_id;
  if current_revision > p_updated_at then return; end if;
  insert into public.sync_tombstones as t (user_id, table_name, row_id, updated_at)
    values (owner_id, p_table, p_id, p_updated_at)
    on conflict (user_id, table_name, row_id) do update set updated_at = greatest(t.updated_at, excluded.updated_at);
  execute format('delete from public.%I where user_id = $1 and %I::text = $2 and updated_at <= $3', p_table, key_column)
    using owner_id, p_id, p_updated_at;
end;
$$;
revoke all on function public.sc_delete_row(text,text,timestamptz) from public;
grant execute on function public.sc_delete_row(text,text,timestamptz) to authenticated;

-- Run updates promptly when the browser is open. The app also catches up on focus/online.
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  foreach t in array array['task_completion','touches','money','rituals','evidence','settings','guides','ai_chats','sync_tombstones'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
