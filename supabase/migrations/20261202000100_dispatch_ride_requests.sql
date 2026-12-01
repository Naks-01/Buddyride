create or replace function public.dispatch_ride_to_driver(p_ride_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  passenger_uuid uuid := auth.uid();
  ride_row public.rides%rowtype;
  ride_category text;
  trips_needed integer;
  selected_driver uuid;
begin
  if passenger_uuid is null then
    raise exception 'Authentication required';
  end if;

  select * into ride_row
  from public.rides
  where id = p_ride_id
  for update;

  if not found or ride_row.passenger_id <> passenger_uuid then
    raise exception 'Ride not found for this passenger';
  end if;
  if ride_row.status <> 'searching' or ride_row.driver_id is not null then
    raise exception 'Ride is not available for dispatch';
  end if;
  if ride_row.offered_driver_id is not null and ride_row.offer_expires_at > now() then
    return ride_row.offered_driver_id;
  end if;

  ride_category := coalesce(
    nullif(ride_row.ride_category, ''),
    nullif(ride_row.category, ''),
    nullif(ride_row.ride_type, ''),
    'buddy_plus'
  );
  trips_needed := case when coalesce(ride_row.distance_km, 0) >= 100 then 2 else 1 end;

  select ds.driver_id into selected_driver
  from public.driver_status ds
  join public.profiles p on p.id = ds.driver_id
  where ds.is_online
    and ds.updated_at > now() - interval '5 minutes'
    and p.role = 'driver'
    and p.is_verified is true
    and p.verification_status in ('approved', 'verified')
    and not coalesce(p.is_banned, false)
    and not exists (
      select 1
      from public.rides active_ride
      where active_ride.driver_id = ds.driver_id
        and active_ride.status in ('accepted', 'driver_arriving', 'driver_arrived', 'arrived', 'picked_up', 'en_route', 'in_progress')
    )
    and not exists (
      select 1
      from public.rides offered_ride
      where offered_ride.offered_driver_id = ds.driver_id
        and offered_ride.status = 'searching'
        and offered_ride.offer_expires_at > now()
    )
    and exists (
      select 1
      from public.driver_bundles b
      where b.driver_id = ds.driver_id
        and b.category = ride_category
        and b.status = 'active'
        and b.expires_at > now()
        and b.trips_remaining > 0
      group by b.driver_id
      having sum(b.trips_remaining) >= trips_needed
    )
    and 6371 * 2 * asin(sqrt(
      power(sin(radians(ds.lat - ride_row.pickup_lat) / 2), 2)
      + cos(radians(ride_row.pickup_lat)) * cos(radians(ds.lat))
      * power(sin(radians(ds.lng - ride_row.pickup_lng) / 2), 2)
    )) <= least(10, greatest(2, coalesce(p.search_radius_km, 2)))
  order by 6371 * 2 * asin(sqrt(
    power(sin(radians(ds.lat - ride_row.pickup_lat) / 2), 2)
    + cos(radians(ride_row.pickup_lat)) * cos(radians(ds.lat))
    * power(sin(radians(ds.lng - ride_row.pickup_lng) / 2), 2)
  ))
  limit 1
  for update of ds skip locked;

  if selected_driver is null then
    return null;
  end if;

  perform set_config('buddyride.internal_ride_update', 'on', true);
  update public.rides
  set offered_driver_id = selected_driver,
      offer_expires_at = now() + interval '15 seconds'
  where id = p_ride_id;

  insert into public.ride_requests (ride_id, driver_id, status)
  values (p_ride_id, selected_driver, 'pending');

  return selected_driver;
end;
$$;

revoke all on function public.dispatch_ride_to_driver(uuid) from public, anon;
grant execute on function public.dispatch_ride_to_driver(uuid) to authenticated;
