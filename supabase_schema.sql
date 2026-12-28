-- =============================================================================
-- Personal Network — Supabase Postgres Schema & Row-Level Security (RLS)
-- =============================================================================
-- Run this migration inside the Supabase SQL Editor.
-- Safe to re-run (uses IF NOT EXISTS and DROP POLICY IF EXISTS where needed).
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- Helper trigger function for updated_at
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. contacts — People currently on the network (lat/lng NULL = Unmapped tray)
-- -----------------------------------------------------------------------------
create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  full_name text not null,
  headline_role text,
  organization text,
  city_label text,
  lat double precision,
  lng double precision,
  linkedin_url text,
  instagram_handle text,
  email text,
  source text not null default 'manual'
    check (source in ('manual', 'linkedin', 'instagram', 'both')),
  is_mutual boolean not null default false,
  how_we_met text,
  scratchpad_md text not null default '',
  tags text[] not null default '{}',
  follow_up_days integer not null default 90
    check (follow_up_days in (30, 60, 90, 180)),
  last_contacted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_contacts_user_id on public.contacts (user_id);
create index if not exists idx_contacts_user_unmapped on public.contacts (user_id) where lat is null or lng is null;
create index if not exists idx_contacts_user_name on public.contacts (user_id, lower(full_name));

drop trigger if exists trg_contacts_updated_at on public.contacts;
create trigger trg_contacts_updated_at
  before update on public.contacts
  for each row execute function public.set_updated_at();

alter table public.contacts enable row level security;

drop policy if exists "contacts_select_own" on public.contacts;
create policy "contacts_select_own" on public.contacts
  for select using (auth.uid() = user_id);

drop policy if exists "contacts_insert_own" on public.contacts;
create policy "contacts_insert_own" on public.contacts
  for insert with check (auth.uid() = user_id);

drop policy if exists "contacts_update_own" on public.contacts;
create policy "contacts_update_own" on public.contacts
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "contacts_delete_own" on public.contacts;
create policy "contacts_delete_own" on public.contacts
  for delete using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 2. contact_notes — Chronological dated log per person
-- -----------------------------------------------------------------------------
create table if not exists public.contact_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  note_type text not null default 'note'
    check (note_type in ('note', 'call', 'coffee', 'event', 'message')),
  body text not null,
  occurred_at timestamptz not null default now()
);

create index if not exists idx_contact_notes_contact_occurred
  on public.contact_notes (contact_id, occurred_at desc);
create index if not exists idx_contact_notes_user_id
  on public.contact_notes (user_id);

alter table public.contact_notes enable row level security;

drop policy if exists "contact_notes_select_own" on public.contact_notes;
create policy "contact_notes_select_own" on public.contact_notes
  for select using (auth.uid() = user_id);

drop policy if exists "contact_notes_insert_own" on public.contact_notes;
create policy "contact_notes_insert_own" on public.contact_notes
  for insert with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.contacts c
      where c.id = contact_id and c.user_id = auth.uid()
    )
  );

drop policy if exists "contact_notes_update_own" on public.contact_notes;
create policy "contact_notes_update_own" on public.contact_notes
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "contact_notes_delete_own" on public.contact_notes;
create policy "contact_notes_delete_own" on public.contact_notes
  for delete using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 3. candidate_pool — Imported contacts NOT yet on the globe
-- -----------------------------------------------------------------------------
create table if not exists public.candidate_pool (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  full_name text not null,
  headline_role text,
  organization text,
  linkedin_url text,
  instagram_handle text,
  email text,
  source text not null default 'linkedin'
    check (source in ('linkedin', 'instagram', 'both')),
  is_mutual boolean not null default false,
  connected_on text,
  status text not null default 'queued'
    check (status in ('queued', 'in_deck', 'added', 'removed')),
  last_shown_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_candidate_pool_queue
  on public.candidate_pool (user_id, status, last_shown_at asc nulls first, is_mutual desc, created_at asc);
create index if not exists idx_candidate_pool_linkedin
  on public.candidate_pool (user_id, lower(linkedin_url)) where linkedin_url is not null;
create index if not exists idx_candidate_pool_instagram
  on public.candidate_pool (user_id, lower(instagram_handle)) where instagram_handle is not null;

alter table public.candidate_pool enable row level security;

drop policy if exists "candidate_pool_select_own" on public.candidate_pool;
create policy "candidate_pool_select_own" on public.candidate_pool
  for select using (auth.uid() = user_id);

drop policy if exists "candidate_pool_insert_own" on public.candidate_pool;
create policy "candidate_pool_insert_own" on public.candidate_pool
  for insert with check (auth.uid() = user_id);

drop policy if exists "candidate_pool_update_own" on public.candidate_pool;
create policy "candidate_pool_update_own" on public.candidate_pool
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "candidate_pool_delete_own" on public.candidate_pool;
create policy "candidate_pool_delete_own" on public.candidate_pool
  for delete using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 4. add_deck_state — Tracks the 24-hour rotating deck per user
-- -----------------------------------------------------------------------------
create table if not exists public.add_deck_state (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  last_refreshed_at timestamptz not null default now(),
  next_refresh_at timestamptz not null default (now() + interval '24 hours')
);

alter table public.add_deck_state enable row level security;

drop policy if exists "add_deck_state_select_own" on public.add_deck_state;
create policy "add_deck_state_select_own" on public.add_deck_state
  for select using (auth.uid() = user_id);

drop policy if exists "add_deck_state_insert_own" on public.add_deck_state;
create policy "add_deck_state_insert_own" on public.add_deck_state
  for insert with check (auth.uid() = user_id);

drop policy if exists "add_deck_state_update_own" on public.add_deck_state;
create policy "add_deck_state_update_own" on public.add_deck_state
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "add_deck_state_delete_own" on public.add_deck_state;
create policy "add_deck_state_delete_own" on public.add_deck_state
  for delete using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- Optional atomic RPC: Rotate the 24-hour Add Deck for the signed-in user
-- -----------------------------------------------------------------------------
create or replace function public.refresh_add_deck(
  p_deck_size integer default 10,
  p_force boolean default false
)
returns public.add_deck_state
language plpgsql
security invoker
as $$
declare
  v_user uuid := auth.uid();
  v_state public.add_deck_state;
  v_now timestamptz := now();
begin
  if v_user is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_state
  from public.add_deck_state
  where user_id = v_user
  for update;

  if not found then
    insert into public.add_deck_state (user_id, last_refreshed_at, next_refresh_at)
    values (v_user, v_now, v_now + interval '24 hours')
    returning * into v_state;
    p_force := true;
  end if;

  if not p_force and v_now < v_state.next_refresh_at then
    return v_state;
  end if;

  -- Push any remaining in_deck candidates to the back of the queue
  update public.candidate_pool
  set status = 'queued',
      last_shown_at = v_now
  where user_id = v_user
    and status = 'in_deck';

  -- Deal up to p_deck_size queued candidates ordered by least-recently shown, mutuals first
  with next_batch as (
    select id
    from public.candidate_pool
    where user_id = v_user
      and status = 'queued'
    order by last_shown_at asc nulls first, is_mutual desc, created_at asc
    limit greatest(1, p_deck_size)
  )
  update public.candidate_pool c
  set status = 'in_deck'
  from next_batch nb
  where c.id = nb.id;

  update public.add_deck_state
  set last_refreshed_at = v_now,
      next_refresh_at = v_now + interval '24 hours'
  where user_id = v_user
  returning * into v_state;

  return v_state;
end;
$$;
