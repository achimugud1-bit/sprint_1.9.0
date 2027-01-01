-- Phase 5: encrypted AI key slots. Run once in the Supabase SQL editor (after schema.sql on a new project,
-- or on its own for an existing project). Nothing here touches existing sprint records.
-- Keys are stored only as ciphertext (AES-256-GCM). The encryption key lives on the browser service
-- (env AI_CREDENTIAL_KEY), not in the database, so a database copy alone cannot reveal a key.
begin;

create table if not exists public.ai_provider_slots (
  user_id        uuid not null references auth.users on delete cascade,
  slot           smallint not null check (slot between 1 and 4),
  provider       text not null check (provider in ('groq')),
  model          text not null,
  key_ciphertext text not null,
  key_iv         text not null,
  key_tag        text not null,
  key_last4      text not null check (char_length(key_last4) = 4),
  updated_at     timestamptz not null default now(),
  primary key (user_id, slot)
);

alter table public.ai_provider_slots enable row level security;

drop policy if exists "own ai slots" on public.ai_provider_slots;
create policy "own ai slots" on public.ai_provider_slots
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Signed-out callers have no access at all.
revoke all on public.ai_provider_slots from anon;

commit;
