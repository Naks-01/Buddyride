begin;

-- Lock the public BuddyRide bundle catalog to the approved 30-day pricing.
-- Deactivate any legacy or extra tiers; restore only the 10 published tiers below.

update public.bundle_prices
set is_active = false
where not (
  (category = 'buddy_lite' and trips in (5,8,12) and valid_days = 30
    and price in (25,35,50))
  or (category = 'buddy_plus' and trips in (5,8,12,35) and valid_days = 30
    and price in (30,45,65,130))
  or (category = 'buddy_max' and trips in (5,8,35) and valid_days = 30
    and price in (40,60,180))
);

delete from public.bundle_prices
where not (
  (category = 'buddy_lite' and trips in (5,8,12) and valid_days = 30
    and price in (25,35,50))
  or (category = 'buddy_plus' and trips in (5,8,12,35) and valid_days = 30
    and price in (30,45,65,130))
  or (category = 'buddy_max' and trips in (5,8,35) and valid_days = 30
    and price in (40,60,180))
);

-- Remove duplicate tiers, retaining the lowest database id.
delete from public.bundle_prices duplicate
using public.bundle_prices retained
where duplicate.category = retained.category
  and duplicate.trips = retained.trips
  and duplicate.valid_days = retained.valid_days
  and duplicate.price = retained.price
  and duplicate.id > retained.id;

insert into public.bundle_prices (category, trips, price, valid_days, is_active)
values
  ('buddy_lite', 5, 25, 30, true),
  ('buddy_lite', 8, 35, 30, true),
  ('buddy_lite', 12, 50, 30, true),
  ('buddy_plus', 5, 30, 30, true),
  ('buddy_plus', 8, 45, 30, true),
  ('buddy_plus', 12, 65, 30, true),
  ('buddy_plus', 35, 130, 30, true),
  ('buddy_max', 5, 40, 30, true),
  ('buddy_max', 8, 60, 30, true),
  ('buddy_max', 35, 180, 30, true)
on conflict do nothing;

-- Reapply exact values to every published tier.
update public.bundle_prices set price = 25, valid_days = 30, is_active = true
where category = 'buddy_lite' and trips = 5;
update public.bundle_prices set price = 35, valid_days = 30, is_active = true
where category = 'buddy_lite' and trips = 8;
update public.bundle_prices set price = 50, valid_days = 30, is_active = true
where category = 'buddy_lite' and trips = 12;
update public.bundle_prices set price = 30, valid_days = 30, is_active = true
where category = 'buddy_plus' and trips = 5;
update public.bundle_prices set price = 45, valid_days = 30, is_active = true
where category = 'buddy_plus' and trips = 8;
update public.bundle_prices set price = 65, valid_days = 30, is_active = true
where category = 'buddy_plus' and trips = 12;
update public.bundle_prices set price = 130, valid_days = 30, is_active = true
where category = 'buddy_plus' and trips = 35;
update public.bundle_prices set price = 40, valid_days = 30, is_active = true
where category = 'buddy_max' and trips = 5;
update public.bundle_prices set price = 60, valid_days = 30, is_active = true
where category = 'buddy_max' and trips = 8;
update public.bundle_prices set price = 180, valid_days = 30, is_active = true
where category = 'buddy_max' and trips = 35;

create unique index if not exists bundle_prices_exact_tier_uidx
  on public.bundle_prices (category, trips);

-- The catalog is immutable from application/admin/database clients.
create or replace function public.lock_exact_bundle_catalog()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  raise exception 'BuddyRide bundle prices and trips are locked';
end;
$$;

drop trigger if exists bundle_prices_lock_exact_catalog on public.bundle_prices;
create trigger bundle_prices_lock_exact_catalog
  before insert or update or delete on public.bundle_prices
  for each row execute function public.lock_exact_bundle_catalog();

-- 100 km is the exact credit boundary: under 100 km costs 1 credit; 100 km or more costs 2.
create or replace function public.locked_bundle_credits(p_distance_km numeric)
returns integer
language sql
immutable
as $$
  select case when coalesce(p_distance_km, 0) >= 100 then 2 else 1 end;
$$;

revoke all on function public.locked_bundle_credits(numeric) from public, anon, authenticated;
grant execute on function public.locked_bundle_credits(numeric) to service_role;

-- Rider trip payment is direct to the assigned driver, in cash or card.
-- Paystack remains reserved for verified driver bundle purchases.
create or replace function public.enforce_direct_ride_payment()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.payment_method not in ('cash', 'card') then
    raise exception 'Passenger trip payment must be cash or card';
  end if;
  new.payment_status := case when new.payment_method = 'card' then 'card_due' else 'cash_due' end;
  return new;
end;
$$;

drop trigger if exists enforce_cash_only_ride_payment on public.rides;
drop trigger if exists enforce_direct_ride_payment on public.rides;
create trigger enforce_direct_ride_payment
  before insert or update of payment_method on public.rides
  for each row execute function public.enforce_direct_ride_payment();

commit;
