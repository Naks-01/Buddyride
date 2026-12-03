alter table public.profiles
  add column if not exists search_radius_km double precision not null default 2;
update public.profiles
set search_radius_km = 2
where search_radius_km is null;
alter table public.profiles
  alter column search_radius_km set default 2,
  alter column search_radius_km set not null;

create table if not exists public.ride_ratings (
  id uuid primary key default gen_random_uuid(),
  ride_id uuid not null unique references public.rides(id) on delete cascade,
  passenger_id uuid not null references public.profiles(id) on delete cascade,
  driver_id uuid not null references public.profiles(id) on delete cascade,
  passenger_rating integer check (passenger_rating between 1 and 5),
  driver_rating integer check (driver_rating between 1 and 5),
  passenger_comment text,
  driver_comment text,
  created_at timestamptz not null default now()
);

alter table public.ride_ratings
  add column if not exists passenger_id uuid references public.profiles(id) on delete cascade,
  add column if not exists driver_id uuid references public.profiles(id) on delete cascade,
  add column if not exists passenger_rating integer check (passenger_rating between 1 and 5),
  add column if not exists driver_rating integer check (driver_rating between 1 and 5),
  add column if not exists passenger_comment text,
  add column if not exists driver_comment text,
  add column if not exists created_at timestamptz not null default now();

alter table public.ride_ratings enable row level security;

drop policy if exists "ratings_participant_select" on public.ride_ratings;
create policy "ratings_participant_select" on public.ride_ratings
for select to authenticated
using (auth.uid() = passenger_id or auth.uid() = driver_id);

drop policy if exists "ratings_participant_insert" on public.ride_ratings;
create policy "ratings_participant_insert" on public.ride_ratings
for insert to authenticated
with check (false);

drop policy if exists "ratings_participant_update" on public.ride_ratings;
create policy "ratings_participant_update" on public.ride_ratings
for update to authenticated
using (false)
with check (false);

grant select on public.ride_ratings to authenticated;

drop policy if exists "Passengers can read online drivers" on public.driver_status;
create policy "Passengers can read online drivers" on public.driver_status
for select to authenticated
using (is_online is true);

grant select on public.ride_requests to authenticated;
alter table public.rides replica identity full;
alter table public.ride_requests replica identity full;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'rides'
    ) then
      alter publication supabase_realtime add table public.rides;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'ride_requests'
    ) then
      alter publication supabase_realtime add table public.ride_requests;
    end if;
  end if;
end;
$$;

create or replace function public.auto_dispatch_ride()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  should_dispatch boolean := false;
begin
  if new.status = 'searching' then
    if tg_op = 'INSERT' then
      should_dispatch := true;
    elsif old.status is distinct from new.status then
      should_dispatch := true;
    end if;
  end if;

  if should_dispatch then
    perform set_config('buddyride.internal_dispatch', 'on', true);
    perform public.dispatch_ride_to_driver(new.id);
    perform set_config('buddyride.internal_dispatch', 'off', true);
  end if;
  return new;
end;
$$;

revoke all on function public.auto_dispatch_ride() from public, anon, authenticated;

drop trigger if exists trigger_auto_dispatch on public.rides;
create trigger trigger_auto_dispatch
after insert or update on public.rides
for each row execute function public.auto_dispatch_ride();
