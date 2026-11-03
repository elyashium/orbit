-- Orbit: user data (brands, campaigns, memories), one row per record, owned by a Supabase user.
-- Run once in the Supabase SQL editor (or `supabase db push`).

create table if not exists public.orbit_records (
  kind        text        not null check (kind in ('brand', 'campaign', 'memory')),
  id          text        not null,
  owner_id    text        not null,
  data        jsonb       not null,
  updated_at  timestamptz not null default now(),
  primary key (kind, id)
);

create index if not exists orbit_records_owner on public.orbit_records (owner_id, kind);

-- Row-level security: a signed-in user can only ever see or change their own rows.
-- (The Orbit server uses the service role for background work and filters by owner itself;
--  these policies protect the table from direct access with the public anon key.)
alter table public.orbit_records enable row level security;

drop policy if exists "own rows: read"   on public.orbit_records;
drop policy if exists "own rows: insert" on public.orbit_records;
drop policy if exists "own rows: update" on public.orbit_records;
drop policy if exists "own rows: delete" on public.orbit_records;

create policy "own rows: read"   on public.orbit_records for select using (owner_id = auth.uid()::text);
create policy "own rows: insert" on public.orbit_records for insert with check (owner_id = auth.uid()::text);
create policy "own rows: update" on public.orbit_records for update using (owner_id = auth.uid()::text) with check (owner_id = auth.uid()::text);
create policy "own rows: delete" on public.orbit_records for delete using (owner_id = auth.uid()::text);
