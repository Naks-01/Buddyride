alter table public.rides
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancelled_by text,
  add column if not exists cancelled_reason text,
  add column if not exists cancellation_fee numeric not null default 0;

update public.rides
set cancellation_fee = 0
where cancellation_fee is null;

alter table public.rides
  alter column cancellation_fee set default 0,
  alter column cancellation_fee set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.rides'::regclass
      and conname = 'rides_cancelled_by_role_check'
  ) then
    alter table public.rides
      add constraint rides_cancelled_by_role_check
      check (cancelled_by is null or cancelled_by in ('passenger', 'driver', 'admin'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.rides'::regclass
      and conname = 'rides_cancellation_fee_nonnegative'
  ) then
    alter table public.rides
      add constraint rides_cancellation_fee_nonnegative
      check (cancellation_fee >= 0);
  end if;
end;
$$;

create or replace function public.enforce_ride_state_machine()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  actor_is_admin boolean;
  internal_update boolean := coalesce(current_setting('buddyride.internal_ride_update', true) = 'on', false);
begin
  select exists (
    select 1 from public.profiles p where p.id = actor_id and p.role = 'admin'
  ) into actor_is_admin;

  if old.driver_id is not null and new.driver_id is distinct from old.driver_id then
    raise exception 'The assigned driver cannot be changed';
  end if;

  if old.offered_driver_id is distinct from new.offered_driver_id
    and not internal_update
    and current_setting('buddyride.internal_dispatch', true) is distinct from 'on' then
    raise exception 'Ride offers can only be changed by dispatch';
  end if;

  if new.status is not distinct from old.status then
    return new;
  end if;

  if old.status = 'searching'
    and new.status = 'accepted'
    and new.driver_id = actor_id
    and old.offered_driver_id = actor_id then
    new.accepted_at := coalesce(new.accepted_at, now());
  elsif old.status = 'accepted'
    and new.status = 'arrived'
    and old.driver_id = actor_id
    and exists (
      select 1
      from public.driver_status ds
      where ds.driver_id = old.driver_id
        and ds.updated_at > now() - interval '2 minutes'
        and 6371000 * 2 * asin(sqrt(least(1.0,
          power(sin(radians(ds.lat - old.pickup_lat) / 2), 2)
          + cos(radians(old.pickup_lat)) * cos(radians(ds.lat))
          * power(sin(radians(ds.lng - old.pickup_lng) / 2), 2)
        ))) <= 50
    ) then
    new.arrived_at := coalesce(new.arrived_at, now());
  elsif old.status = 'arrived'
    and new.status = 'in_progress'
    and old.driver_id = actor_id then
    new.started_at := coalesce(new.started_at, now());
  elsif old.status = 'in_progress'
    and new.status = 'completed'
    and (old.driver_id = actor_id or actor_is_admin) then
    new.completed_at := coalesce(new.completed_at, now());
  elsif new.status = 'cancelled'
    and old.status in ('searching', 'accepted', 'arrived')
    and (
      actor_is_admin
      or
      actor_id = old.passenger_id
      or (old.status in ('accepted', 'arrived') and actor_id = old.driver_id)
    ) then
    new.cancelled_by := case
      when actor_is_admin then 'admin'
      when actor_id = old.passenger_id then 'passenger'
      else 'driver'
    end;
    new.cancelled_at := coalesce(new.cancelled_at, now());
    new.offered_driver_id := null;
    new.offer_expires_at := null;
  else
    raise exception 'Invalid ride transition: % -> %', old.status, new.status;
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_ride_state_machine() from public, anon, authenticated;

drop trigger if exists rides_enforce_state_machine on public.rides;
create trigger rides_enforce_state_machine
  before update on public.rides
  for each row execute function public.enforce_ride_state_machine();

create or replace function public.complete_ride(p_ride_id uuid)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  driver_uuid uuid := auth.uid();
  ride_status text;
begin
  if driver_uuid is null then
    raise exception 'Authentication required';
  end if;

  select r.status
  into ride_status
  from public.rides r
  where r.id = p_ride_id
    and r.driver_id = driver_uuid
  for update;

  if not found then
    raise exception 'Ride must be in progress before it can be completed';
  end if;
  if ride_status = 'cancelled' then
    raise exception 'Cannot complete cancelled ride';
  end if;
  if ride_status <> 'in_progress' then
    raise exception 'Ride must be in progress before it can be completed';
  end if;

  update public.rides
  set status = 'completed',
      completed_at = now()
  where id = p_ride_id
    and driver_id = driver_uuid
    and status = 'in_progress';

  update public.driver_status set is_online = false, updated_at = now() where driver_id = driver_uuid;
  update public.profiles set is_online = false where id = driver_uuid;

  return json_build_object('success', true, 'ride_id', p_ride_id);
end;
$$;

revoke all on function public.complete_ride(uuid) from public, anon;
grant execute on function public.complete_ride(uuid) to authenticated;

drop policy if exists ratings_participant_select on public.ratings;
create policy ratings_participant_select on public.ratings
  for select to authenticated
  using (from_user_id = auth.uid() or to_user_id = auth.uid());
