create table if not exists public.ride_requests (
  id uuid primary key default gen_random_uuid(),
  ride_id uuid not null references public.rides(id) on delete cascade,
  driver_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'expired')),
  expires_at timestamptz not null default (now() + interval '25 seconds'),
  responded_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.ratings (
  id uuid primary key default gen_random_uuid(),
  ride_id uuid not null references public.rides(id) on delete cascade,
  from_user_id uuid not null references public.profiles(id) on delete cascade,
  to_user_id uuid not null references public.profiles(id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  comment text,
  role text not null,
  tip numeric,
  created_at timestamptz not null default now()
);

create table if not exists public.cancellations (
  id uuid primary key default gen_random_uuid(),
  ride_id uuid not null references public.rides(id) on delete cascade,
  cancelled_by uuid not null references public.profiles(id) on delete cascade,
  cancelled_by_role text,
  reason text,
  fee numeric not null default 0,
  created_at timestamptz not null default now()
);

alter table public.ride_requests
  add column if not exists expires_at timestamptz not null default (now() + interval '25 seconds'),
  add column if not exists responded_at timestamptz,
  add column if not exists created_at timestamptz not null default now();

alter table public.ratings
  add column if not exists from_user_id uuid references public.profiles(id) on delete cascade,
  add column if not exists to_user_id uuid references public.profiles(id) on delete cascade,
  add column if not exists rating integer,
  add column if not exists comment text,
  add column if not exists role text,
  add column if not exists tip numeric,
  add column if not exists created_at timestamptz not null default now();

alter table public.cancellations
  add column if not exists cancelled_by_role text,
  add column if not exists reason text,
  add column if not exists fee numeric not null default 0,
  add column if not exists created_at timestamptz not null default now();

alter table public.ride_requests enable row level security;
alter table public.ratings enable row level security;
alter table public.cancellations enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ride_requests' and policyname = 'ride_requests_participant_read') then
    execute $policy$
      create policy ride_requests_participant_read on public.ride_requests
        for select to authenticated
        using (
        driver_id = auth.uid()
        or exists (
          select 1 from public.rides r
          where r.id = ride_requests.ride_id and r.passenger_id = auth.uid()
        )
        )
    $policy$;
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ratings' and policyname = 'ratings_participant_read') then
    execute $policy$
      create policy ratings_participant_read on public.ratings
        for select to authenticated
        using (from_user_id = auth.uid() or to_user_id = auth.uid())
    $policy$;
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cancellations' and policyname = 'cancellations_actor_read') then
    execute $policy$
      create policy cancellations_actor_read on public.cancellations
        for select to authenticated
        using (cancelled_by = auth.uid())
    $policy$;
  end if;
end;
$$;

alter table public.rides
  add column if not exists passenger_id uuid references public.profiles(id) on delete set null,
  add column if not exists driver_id uuid references public.profiles(id) on delete set null,
  add column if not exists status text not null default 'searching',
  add column if not exists offered_driver_id uuid references public.profiles(id) on delete set null,
  add column if not exists offer_expires_at timestamptz,
  add column if not exists tried_driver_ids uuid[] not null default '{}',
  add column if not exists accepted_at timestamptz,
  add column if not exists arrived_at timestamptz,
  add column if not exists started_at timestamptz,
  add column if not exists completed_at timestamptz,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancelled_by text,
  add column if not exists cancel_reason text,
  add column if not exists cancellation_reason text,
  add column if not exists cancellation_fee numeric not null default 0,
  add column if not exists fare_amount numeric,
  add column if not exists pickup_lat double precision,
  add column if not exists pickup_lng double precision,
  add column if not exists pickup_address text,
  add column if not exists dropoff_lat double precision,
  add column if not exists dropoff_lng double precision,
  add column if not exists dropoff_address text,
  add column if not exists route_polyline text,
  add column if not exists distance_meters bigint,
  add column if not exists duration_seconds integer,
  add column if not exists passenger_rating integer,
  add column if not exists driver_rating integer,
  add column if not exists passenger_comment text,
  add column if not exists driver_comment text;

create unique index if not exists ratings_ride_from_role_uidx
  on public.ratings (ride_id, from_user_id, role);

create or replace function public.enforce_ride_state_machine()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  is_admin boolean := auth.role() = 'service_role'
    or exists (select 1 from public.profiles p where p.id = actor_id and p.role = 'admin');
  internal_update boolean := coalesce(current_setting('buddyride.internal_ride_update', true) = 'on', false);
begin
  if is_admin then
    return new;
  end if;

  if old.driver_id is not null and new.driver_id is distinct from old.driver_id then
    raise exception 'The assigned driver cannot be changed';
  end if;

  if old.offered_driver_id is distinct from new.offered_driver_id
    and not internal_update
    and current_setting('buddyride.internal_dispatch', true) is distinct from 'on' then
    raise exception 'Ride offers can only be changed by dispatch';
  end if;

  if new.status is distinct from old.status then
    if new.status = 'accepted'
      and old.status = 'searching'
      and new.driver_id = actor_id
      and old.offered_driver_id = actor_id then
      new.accepted_at := coalesce(new.accepted_at, now());
    elsif new.status = 'arrived'
      and old.status in ('accepted', 'driver_assigned', 'driver_arriving')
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
    elsif new.status = 'in_progress'
      and old.status in ('arrived', 'driver_arrived')
      and old.driver_id = actor_id then
      new.started_at := coalesce(new.started_at, now());
    elsif new.status = 'completed'
      and old.status = 'in_progress'
      and old.driver_id = actor_id then
      new.completed_at := coalesce(new.completed_at, now());
    elsif new.status = 'cancelled'
      and old.status not in ('completed', 'cancelled')
      and actor_id in (old.passenger_id, old.driver_id) then
      new.cancelled_at := coalesce(new.cancelled_at, now());
    else
      raise exception 'Invalid ride transition: % -> %', old.status, new.status;
    end if;
  end if;

  return new;
end;
$$;
revoke all on function public.enforce_ride_state_machine() from public, anon, authenticated;

drop trigger if exists rides_enforce_state_machine on public.rides;
create trigger rides_enforce_state_machine
  before update on public.rides
  for each row execute function public.enforce_ride_state_machine();

do $$
declare
  existing_oid oid;
  existing_argument text;
  existing_return_type text;
begin
  select p.oid, p.proargnames[1], p.prorettype::regtype::text
  into existing_oid, existing_argument, existing_return_type
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'dispatch_ride_to_driver'
    and p.pronargs = 1
    and p.proargtypes[0] = 'uuid'::regtype;

  if existing_oid is not null
    and (existing_argument is distinct from 'ride_id_param' or existing_return_type <> 'json') then
    execute 'drop function public.dispatch_ride_to_driver(uuid)';
  end if;
end;
$$;

create or replace function public.dispatch_ride_to_driver(ride_id_param uuid)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  ride_row public.rides%rowtype;
  ride_category text;
  trips_needed integer;
  selected_driver uuid;
begin
  select * into ride_row
  from public.rides
  where id = ride_id_param
  for update;

  if not found then
    raise exception 'Ride not found';
  end if;
  if actor_id is null and pg_trigger_depth() = 0 then
    raise exception 'Authentication required';
  end if;
  if actor_id is not null
    and actor_id <> ride_row.passenger_id
    and current_setting('buddyride.internal_dispatch', true) is distinct from 'on' then
    raise exception 'Only the passenger or dispatch may request matching';
  end if;
  if ride_row.status <> 'searching' or ride_row.driver_id is not null then
    raise exception 'Ride is not available for dispatch';
  end if;

  update public.ride_requests
  set status = 'expired',
      responded_at = coalesce(responded_at, now())
  where ride_id = ride_id_param
    and status = 'pending'
    and expires_at <= now();

  if ride_row.offered_driver_id is not null
    and ride_row.offer_expires_at > now()
    and exists (
      select 1 from public.ride_requests rr
      where rr.ride_id = ride_id_param
        and rr.driver_id = ride_row.offered_driver_id
        and rr.status = 'pending'
        and rr.expires_at > now()
    ) then
    return json_build_object('success', true, 'driver_id', ride_row.offered_driver_id);
  end if;

  if ride_row.offered_driver_id is not null then
    update public.ride_requests
    set status = 'expired',
        responded_at = coalesce(responded_at, now())
    where ride_id = ride_id_param
      and driver_id = ride_row.offered_driver_id
      and status = 'pending';

    perform set_config('buddyride.internal_ride_update', 'on', true);
    update public.rides
    set offered_driver_id = null,
        offer_expires_at = null,
        tried_driver_ids = array_append(coalesce(tried_driver_ids, '{}'::uuid[]), ride_row.offered_driver_id)
    where id = ride_id_param
    returning * into ride_row;
  end if;

  ride_category := coalesce(
    nullif(ride_row.ride_category, ''),
    nullif(ride_row.ride_type, ''),
    'buddy_plus'
  );
  trips_needed := case when coalesce(ride_row.distance_km, 0) >= 100 then 2 else 1 end;

  select ds.driver_id into selected_driver
  from public.driver_status ds
  join public.profiles p on p.id = ds.driver_id
  cross join lateral (
    select 6371 * 2 * asin(sqrt(least(1.0,
      power(sin(radians(ds.lat - ride_row.pickup_lat) / 2), 2)
      + cos(radians(ride_row.pickup_lat)) * cos(radians(ds.lat))
      * power(sin(radians(ds.lng - ride_row.pickup_lng) / 2), 2)
    ))) as distance_km
  ) distance
  where ds.is_online is true
    and ds.updated_at > now() - interval '5 minutes'
    and p.role = 'driver'
    and p.is_verified is true
    and p.verification_status = 'approved'
    and not coalesce(p.is_banned, false)
    and distance.distance_km <= least(5, greatest(2, coalesce(p.search_radius_km, 5)))
    and not coalesce(ride_row.tried_driver_ids, '{}'::uuid[]) @> array[ds.driver_id]
    and not exists (
      select 1
      from public.rides active_ride
      where active_ride.driver_id = ds.driver_id
        and active_ride.status in ('accepted', 'driver_arriving', 'driver_arrived', 'arrived', 'picked_up', 'en_route', 'in_progress', 'on_trip', 'driving_to_destination')
    )
    and not exists (
      select 1
      from public.ride_requests pending_request
      where pending_request.driver_id = ds.driver_id
        and pending_request.status = 'pending'
        and pending_request.expires_at > now()
    )
    and exists (
      select 1
      from public.driver_bundles b
      where b.driver_id = ds.driver_id
        and b.category = ride_category
        and b.status = 'active'
        and (b.expires_at is null or b.expires_at > now())
        and b.trips_remaining > 0
      group by b.driver_id
      having sum(b.trips_remaining) >= trips_needed
    )
  order by distance.distance_km
  limit 1
  for update of ds skip locked;

  if selected_driver is null then
    return json_build_object('success', false, 'reason', 'no_eligible_driver');
  end if;

  perform set_config('buddyride.internal_dispatch', 'on', true);
  perform set_config('buddyride.internal_ride_update', 'on', true);
  update public.rides
  set offered_driver_id = selected_driver,
      offer_expires_at = now() + interval '25 seconds',
      status = 'searching'
  where id = ride_id_param;

  insert into public.ride_requests (ride_id, driver_id, status, expires_at)
  values (ride_id_param, selected_driver, 'pending', now() + interval '25 seconds');

  return json_build_object('success', true, 'driver_id', selected_driver);
end;
$$;

revoke all on function public.dispatch_ride_to_driver(uuid) from public, anon;
grant execute on function public.dispatch_ride_to_driver(uuid) to authenticated;

do $$
declare
  existing_oid oid;
  existing_return_type text;
begin
  select p.oid, p.prorettype::regtype::text
  into existing_oid, existing_return_type
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'accept_ride_with_bundle'
    and p.pronargs = 1
    and p.proargtypes[0] = 'uuid'::regtype;

  if existing_oid is not null and existing_return_type <> 'json' then
    execute 'drop function public.accept_ride_with_bundle(uuid)';
  end if;
end;
$$;

create or replace function public.accept_ride_with_bundle(p_ride_id uuid)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  driver_uuid uuid := auth.uid();
  ride_row public.rides%rowtype;
  request_row public.ride_requests%rowtype;
  bundle_row public.driver_bundles%rowtype;
  ride_category text;
  credits_needed integer := 1;
  credits_left integer := 0;
  credits_from_bundle integer;
  remaining_credits integer;
begin
  if driver_uuid is null then
    raise exception 'Authentication required';
  end if;

  select * into ride_row
  from public.rides
  where id = p_ride_id
  for update;
  if not found then
    raise exception 'Ride not found';
  end if;
  if ride_row.status <> 'searching'
    or ride_row.driver_id is not null
    or ride_row.offered_driver_id is distinct from driver_uuid
    or ride_row.offer_expires_at is null
    or ride_row.offer_expires_at <= now() then
    raise exception 'Ride offer is no longer available';
  end if;

  select * into request_row
  from public.ride_requests
  where ride_id = p_ride_id
    and driver_id = driver_uuid
    and status = 'pending'
    and expires_at > now()
  for update;
  if not found then
    raise exception 'Ride request expired or already answered';
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = driver_uuid
      and p.role = 'driver'
      and p.is_verified is true
      and p.verification_status = 'approved'
      and not coalesce(p.is_banned, false)
  ) then
    raise exception 'Driver account is not approved';
  end if;

  perform 1
  from public.driver_status ds
  where ds.driver_id = driver_uuid
    and ds.is_online is true
    and ds.updated_at > now() - interval '5 minutes'
  for update;
  if not found then
    raise exception 'Driver must be online to accept a ride';
  end if;

  if exists (
    select 1 from public.rides active_ride
    where active_ride.driver_id = driver_uuid
      and active_ride.status in ('accepted', 'driver_arriving', 'driver_arrived', 'arrived', 'picked_up', 'en_route', 'in_progress', 'on_trip', 'driving_to_destination')
  ) then
    raise exception 'Driver already has an active ride';
  end if;

  ride_category := coalesce(
    nullif(ride_row.ride_category, ''),
    nullif(ride_row.ride_type, ''),
    'buddy_plus'
  );
  if coalesce(ride_row.distance_km, 0) >= 100 then
    credits_needed := 2;
  end if;
  remaining_credits := credits_needed;

  for bundle_row in
    select *
    from public.driver_bundles b
    where b.driver_id = driver_uuid
      and b.category = ride_category
      and b.status = 'active'
      and (b.expires_at is null or b.expires_at > now())
      and b.trips_remaining > 0
    order by b.expires_at asc nulls last, b.created_at asc
    for update
  loop
    credits_from_bundle := least(bundle_row.trips_remaining, remaining_credits);
    update public.driver_bundles
    set trips_remaining = trips_remaining - credits_from_bundle,
        updated_at = now()
    where id = bundle_row.id;
    remaining_credits := remaining_credits - credits_from_bundle;
    exit when remaining_credits = 0;
  end loop;

  if remaining_credits > 0 then
    raise exception 'NO_CREDITS: Buy a matching bundle to accept rides';
  end if;

  perform set_config('buddyride.internal_ride_update', 'on', true);
  update public.ride_requests
  set status = 'accepted',
      responded_at = now()
  where id = request_row.id
    and status = 'pending';

  update public.rides
  set driver_id = driver_uuid,
      status = 'accepted',
      accepted_at = now(),
      offered_driver_id = null,
      offer_expires_at = null
  where id = p_ride_id
    and status = 'searching'
    and driver_id is null
    and offered_driver_id = driver_uuid;
  if not found then
    raise exception 'Ride was accepted by another driver';
  end if;

  update public.driver_status
  set is_online = false,
      updated_at = now()
  where driver_id = driver_uuid;
  update public.profiles set is_online = false where id = driver_uuid;

  select coalesce(sum(b.trips_remaining), 0)::integer into credits_left
  from public.driver_bundles b
  where b.driver_id = driver_uuid
    and b.category = ride_category
    and b.status = 'active'
    and (b.expires_at is null or b.expires_at > now());

  return json_build_object(
    'success', true,
    'credits_used', credits_needed,
    'trips_remaining', credits_left,
    'ride_id', p_ride_id
  );
end;
$$;

revoke all on function public.accept_ride_with_bundle(uuid) from public, anon;
grant execute on function public.accept_ride_with_bundle(uuid) to authenticated;

create or replace function public.accept_ride(ride_id_param uuid, driver_id_param uuid)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or auth.uid() <> driver_id_param then
    raise exception 'Driver identity does not match the authenticated user';
  end if;
  return public.accept_ride_with_bundle(ride_id_param);
end;
$$;

revoke all on function public.accept_ride(uuid, uuid) from public, anon;
grant execute on function public.accept_ride(uuid, uuid) to authenticated;

do $$
declare
  existing_oid oid;
  first_argument text;
  second_argument text;
  existing_return_type text;
begin
  select p.oid, p.proargnames[1], p.proargnames[2], p.prorettype::regtype::text
  into existing_oid, first_argument, second_argument, existing_return_type
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'decline_ride'
    and p.pronargs = 2
    and p.proargtypes[0] = 'uuid'::regtype
    and p.proargtypes[1] = 'uuid'::regtype;

  if existing_oid is not null
    and (first_argument is distinct from 'ride_id_param'
      or second_argument is distinct from 'driver_id_param'
      or existing_return_type <> 'json') then
    execute 'drop function public.decline_ride(uuid, uuid)';
  end if;
end;
$$;

create or replace function public.decline_ride(ride_id_param uuid, driver_id_param uuid)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ride_row public.rides%rowtype;
begin
  if auth.uid() is null or auth.uid() <> driver_id_param then
    raise exception 'Driver identity does not match the authenticated user';
  end if;

  select * into ride_row
  from public.rides
  where id = ride_id_param
  for update;
  if not found
    or ride_row.status <> 'searching'
    or ride_row.offered_driver_id <> driver_id_param then
    raise exception 'Ride offer is no longer assigned to this driver';
  end if;

  update public.ride_requests
  set status = case when expires_at <= now() then 'expired' else 'declined' end,
      responded_at = now()
  where ride_id = ride_id_param
    and driver_id = driver_id_param
    and status = 'pending';
  if not found then
    raise exception 'Ride request is no longer pending';
  end if;

  perform set_config('buddyride.internal_dispatch', 'on', true);
  perform set_config('buddyride.internal_ride_update', 'on', true);
  update public.rides
  set offered_driver_id = null,
      offer_expires_at = null,
      tried_driver_ids = array_append(coalesce(tried_driver_ids, '{}'::uuid[]), driver_id_param)
  where id = ride_id_param;

  return public.dispatch_ride_to_driver(ride_id_param);
end;
$$;

revoke all on function public.decline_ride(uuid, uuid) from public, anon;
grant execute on function public.decline_ride(uuid, uuid) to authenticated;
do $$
begin
  if to_regprocedure('public.decline_ride(uuid)') is not null then
    execute 'revoke all on function public.decline_ride(uuid) from public, anon, authenticated';
  end if;
end;
$$;

do $$
declare
  existing_oid oid;
  first_argument text;
  second_argument text;
  third_argument text;
  existing_return_type text;
begin
  select p.oid, p.proargnames[1], p.proargnames[2], p.proargnames[3], p.prorettype::regtype::text
  into existing_oid, first_argument, second_argument, third_argument, existing_return_type
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'cancel_ride'
    and p.pronargs = 3
    and p.proargtypes[0] = 'uuid'::regtype
    and p.proargtypes[1] = 'uuid'::regtype
    and p.proargtypes[2] = 'text'::regtype;

  if existing_oid is not null
    and (first_argument is distinct from 'ride_id_param'
      or second_argument is distinct from 'cancelled_by_param'
      or third_argument is distinct from 'reason_param'
      or existing_return_type <> 'json') then
    execute 'drop function public.cancel_ride(uuid, uuid, text)';
  end if;
end;
$$;

do $$
declare
  existing_oid oid;
  existing_return_type text;
begin
  select p.oid, p.prorettype::regtype::text
  into existing_oid, existing_return_type
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'complete_ride'
    and p.pronargs = 1
    and p.proargtypes[0] = 'uuid'::regtype;

  if existing_oid is not null and existing_return_type <> 'json' then
    execute 'drop function public.complete_ride(uuid)';
  end if;
end;
$$;

create or replace function public.complete_ride(p_ride_id uuid)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  driver_uuid uuid := auth.uid();
begin
  if driver_uuid is null then
    raise exception 'Authentication required';
  end if;

  update public.rides
  set status = 'completed',
      completed_at = now()
  where id = p_ride_id
    and driver_id = driver_uuid
    and status = 'in_progress';
  if not found then
    raise exception 'Ride must be in progress before it can be completed';
  end if;

  update public.driver_status set is_online = false, updated_at = now() where driver_id = driver_uuid;
  update public.profiles set is_online = false where id = driver_uuid;

  return json_build_object('success', true, 'ride_id', p_ride_id);
end;
$$;

revoke all on function public.complete_ride(uuid) from public, anon;
grant execute on function public.complete_ride(uuid) to authenticated;

create or replace function public.cancel_ride(ride_id_param uuid, cancelled_by_param uuid, reason_param text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  ride_row public.rides%rowtype;
  cancellation_fee numeric := 0;
  actor_role text;
begin
  if actor_id is null or actor_id <> cancelled_by_param then
    raise exception 'Cancellation user does not match the authenticated user';
  end if;

  select * into ride_row
  from public.rides
  where id = ride_id_param
  for update;
  if not found or actor_id not in (ride_row.passenger_id, ride_row.driver_id) then
    raise exception 'Ride not found for this user';
  end if;
  if ride_row.status in ('completed', 'cancelled') then
    raise exception 'Ride can no longer be cancelled';
  end if;

  actor_role := case when actor_id = ride_row.passenger_id then 'passenger' else 'driver' end;
  if ride_row.status = 'accepted'
    and ride_row.accepted_at < now() - interval '2 minutes' then
    cancellation_fee := 15;
  end if;

  update public.ride_requests
  set status = 'expired',
      responded_at = coalesce(responded_at, now())
  where ride_id = ride_id_param
    and status = 'pending';

  perform set_config('buddyride.internal_ride_update', 'on', true);
  update public.rides
  set status = 'cancelled',
      cancelled_at = now(),
      cancelled_by = actor_role,
      cancel_reason = reason_param,
      cancellation_reason = reason_param,
      cancellation_fee = cancellation_fee,
      offered_driver_id = null,
      offer_expires_at = null
  where id = ride_id_param;

  insert into public.cancellations (ride_id, cancelled_by, cancelled_by_role, reason, fee)
  values (ride_id_param, actor_id, actor_role, reason_param, cancellation_fee);

  if ride_row.driver_id is not null then
    update public.driver_status set is_online = false, updated_at = now() where driver_id = ride_row.driver_id;
    update public.profiles set is_online = false where id = ride_row.driver_id;
  end if;

  return json_build_object('success', true, 'fee', cancellation_fee);
end;
$$;

revoke all on function public.cancel_ride(uuid, uuid, text) from public, anon;
grant execute on function public.cancel_ride(uuid, uuid, text) to authenticated;

create or replace function public.submit_ride_rating(p_ride_id uuid, p_rating integer, p_comment text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid := auth.uid();
  ride_row public.rides%rowtype;
  recipient_id uuid;
  rating_role text;
begin
  if actor_id is null then
    raise exception 'Authentication required';
  end if;
  if p_rating < 1 or p_rating > 5 then
    raise exception 'Rating must be between 1 and 5';
  end if;
  if p_rating < 4 and length(trim(coalesce(p_comment, ''))) = 0 then
    raise exception 'A comment is required for ratings below 4 stars';
  end if;

  select * into ride_row
  from public.rides
  where id = p_ride_id
    and status = 'completed';
  if not found or ride_row.driver_id is null then
    raise exception 'Only completed rides can be rated';
  end if;

  if actor_id = ride_row.passenger_id then
    recipient_id := ride_row.driver_id;
    rating_role := 'passenger_rates_driver';
    update public.rides
    set passenger_rating = p_rating,
        passenger_comment = nullif(trim(p_comment), '')
    where id = p_ride_id;
  elsif actor_id = ride_row.driver_id then
    recipient_id := ride_row.passenger_id;
    rating_role := 'driver_rates_passenger';
    update public.rides
    set driver_rating = p_rating,
        driver_comment = nullif(trim(p_comment), '')
    where id = p_ride_id;
  else
    raise exception 'Only ride participants may submit a rating';
  end if;

  insert into public.ratings (ride_id, from_user_id, to_user_id, rating, comment, role)
  values (p_ride_id, actor_id, recipient_id, p_rating, nullif(trim(p_comment), ''), rating_role)
  on conflict (ride_id, from_user_id, role) do nothing;
  if not found then
    raise exception 'This ride has already been rated by this user';
  end if;

  update public.profiles
  set rating = (
    select avg(r.rating)::numeric
    from public.ratings r
    where r.to_user_id = recipient_id
  )
  where id = recipient_id;
end;
$$;

revoke all on function public.submit_ride_rating(uuid, integer, text) from public, anon;
grant execute on function public.submit_ride_rating(uuid, integer, text) to authenticated;

revoke all on function public.submit_ride_rating(uuid, integer, text) from public, anon;
grant execute on function public.submit_ride_rating(uuid, integer, text) to authenticated;
