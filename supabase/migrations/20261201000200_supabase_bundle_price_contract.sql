-- Align bundle pricing and activation with bundle_prices' category/trips/price/
-- valid_days/is_active contract while retaining legacy bundle-reader columns.

alter table public.bundle_prices
  add column if not exists valid_days integer,
  add column if not exists is_active boolean not null default true;

update public.bundle_prices set valid_days = 30 where valid_days is null;
alter table public.bundle_prices alter column valid_days set not null;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bundle_prices' and column_name = 'active'
  ) then
    execute 'update public.bundle_prices set is_active = active';
  end if;
end
$$;

do $$
declare
  price_constraint record;
begin
  for price_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.bundle_prices'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%price%'
  loop
    execute format('alter table public.bundle_prices drop constraint %I', price_constraint.conname);
  end loop;
end
$$;

alter table public.bundle_prices
  add constraint bundle_prices_valid_days_positive_check check (valid_days > 0) not valid;

drop index if exists public.bundle_prices_category_uidx;

alter table public.bundle_purchases
  add column if not exists valid_days integer;

update public.bundle_purchases set valid_days = 30 where valid_days is null;
alter table public.bundle_purchases
  alter column valid_days set default 30,
  alter column valid_days set not null;

alter table public.driver_bundles
  add column if not exists category text default 'buddy_plus',
  add column if not exists bundle_category text,
  add column if not exists bundle_expires_at timestamptz;

update public.driver_bundles
set bundle_category = coalesce(bundle_category, category),
    bundle_expires_at = coalesce(bundle_expires_at, expires_at);

alter table public.driver_bundles
  alter column bundle_category set not null,
  alter column bundle_expires_at set not null,
  alter column expires_at drop default;

drop policy if exists bundle_prices_read_active on public.bundle_prices;
create policy bundle_prices_read_active on public.bundle_prices for select to authenticated
  using (is_active or public.is_admin());

create or replace function public.activate_paid_bundle_purchase(p_reference text, p_transaction_id bigint)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  purchase public.bundle_purchases%rowtype;
  new_bundle_id uuid;
  expiry timestamptz;
begin
  select * into purchase from public.bundle_purchases
    where paystack_reference = p_reference for update;
  if not found then raise exception 'Bundle purchase reference not found'; end if;
  if purchase.status = 'paid' then
    if purchase.paystack_transaction_id is distinct from p_transaction_id then
      raise exception 'Reference already paid with a different transaction';
    end if;
    return purchase.activated_bundle_id;
  end if;
  if purchase.status <> 'pending' then raise exception 'Bundle purchase is not pending'; end if;
  if purchase.trips <= 0 or purchase.valid_days <= 0
    or purchase.category not in ('buddy_lite', 'buddy_plus', 'buddy_max') then
    raise exception 'Bundle purchase configuration is invalid';
  end if;

  expiry := now() + make_interval(days => purchase.valid_days);
  update public.bundle_purchases set status = 'paid', paid_at = now(),
    paystack_transaction_id = p_transaction_id
    where id = purchase.id;

  insert into public.driver_bundles (
    driver_id, purchase_id, bundle_id, category, bundle_category,
    trips_total, trips_remaining, price, amount_paid, status, payment_reference,
    expires_at, bundle_expires_at
  ) values (
    purchase.driver_id, purchase.id, purchase.bundle_price_id, purchase.category, purchase.category,
    purchase.trips, purchase.trips, purchase.price, purchase.amount, 'active', purchase.paystack_reference,
    expiry, expiry
  ) returning id into new_bundle_id;

  update public.bundle_purchases set activated_bundle_id = new_bundle_id where id = purchase.id;
  return new_bundle_id;
end;
$$;

revoke all on function public.activate_paid_bundle_purchase(text,bigint) from public, anon, authenticated;
grant execute on function public.activate_paid_bundle_purchase(text,bigint) to service_role;
