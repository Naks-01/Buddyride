-- Upgrade the deployed legacy payment tables without requiring the historical
-- migration chain to be replayed against production.

alter table public.bundle_purchases
  add column if not exists bundle_price_id text,
  add column if not exists category text default 'buddy_plus',
  add column if not exists bundle_name text default 'Legacy bundle',
  add column if not exists trips integer default 1,
  add column if not exists valid_days integer default 30,
  add column if not exists amount numeric(10,2),
  add column if not exists price numeric(10,2) default 0,
  add column if not exists currency text default 'ZAR',
  add column if not exists paystack_reference text,
  add column if not exists status text default 'failed',
  add column if not exists paystack_transaction_id bigint,
  add column if not exists paid_at timestamptz,
  add column if not exists activated_bundle_id uuid;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bundle_purchases' and column_name = 'paystack_ref'
  ) then
    execute 'update public.bundle_purchases set paystack_reference = coalesce(paystack_reference, paystack_ref::text)';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bundle_purchases' and column_name = 'bundle'
  ) then
    execute $sql$
      update public.bundle_purchases
      set category = case
        when lower(bundle::text) like '%lite%' then 'buddy_lite'
        when lower(bundle::text) like '%xl%' or lower(bundle::text) like '%max%' then 'buddy_max'
        else coalesce(category, 'buddy_plus')
      end
      where category is null or category = 'buddy_plus'
    $sql$;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bundle_purchases' and column_name = 'price'
  ) then
    execute 'update public.bundle_purchases set amount = coalesce(amount, price), price = coalesce(price, amount, 0)';
  end if;
end
$$;

update public.bundle_purchases
set category = case when category in ('buddy_lite', 'buddy_plus', 'buddy_max') then category else 'buddy_plus' end,
    bundle_price_id = coalesce(bundle_price_id, category),
    bundle_name = coalesce(nullif(bundle_name, ''), 'Legacy bundle'),
    trips = greatest(coalesce(trips, 1), 1),
    valid_days = greatest(coalesce(valid_days, 30), 1),
    amount = coalesce(amount, 0),
    currency = 'ZAR',
    status = coalesce(status, 'failed');

alter table public.bundle_purchases
  alter column bundle_price_id set not null,
  alter column category set not null,
  alter column bundle_name set not null,
  alter column trips set not null,
  alter column valid_days set not null,
  alter column amount set not null,
  alter column price set not null,
  alter column currency set default 'ZAR',
  alter column status set default 'pending';

create unique index if not exists bundle_purchases_paystack_reference_uidx
  on public.bundle_purchases(paystack_reference)
  where paystack_reference is not null;

alter table public.driver_bundles
  add column if not exists purchase_id uuid,
  add column if not exists bundle_id text,
  add column if not exists category text default 'buddy_plus',
  add column if not exists trips_total integer default 1,
  add column if not exists trips_remaining integer default 0,
  add column if not exists price numeric(10,2) default 0,
  add column if not exists amount_paid numeric(10,2) default 0,
  add column if not exists status text default 'active',
  add column if not exists payment_reference text,
  add column if not exists expires_at timestamptz,
  add column if not exists bundle_category text,
  add column if not exists bundle_expires_at timestamptz;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'driver_bundles' and column_name = 'price'
  ) then
    execute 'update public.driver_bundles set amount_paid = coalesce(amount_paid, price, 0)';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'driver_bundles' and column_name = 'paystack_ref'
  ) then
    execute 'update public.driver_bundles set payment_reference = coalesce(payment_reference, paystack_ref::text)';
  end if;
end
$$;

update public.driver_bundles
set category = case when category in ('buddy_lite', 'buddy_plus', 'buddy_max') then category else 'buddy_plus' end,
    trips_total = greatest(coalesce(trips_total, 1), 1),
    trips_remaining = greatest(coalesce(trips_remaining, 0), 0),
    price = coalesce(price, amount_paid, 0),
    amount_paid = coalesce(amount_paid, price, 0),
    status = coalesce(status, 'active'),
    expires_at = coalesce(expires_at, now() + interval '30 days'),
    bundle_category = coalesce(bundle_category, category),
    bundle_expires_at = coalesce(bundle_expires_at, expires_at, now() + interval '30 days');

alter table public.driver_bundles
  alter column category set not null,
  alter column trips_total set not null,
  alter column trips_remaining set not null,
  alter column price set not null,
  alter column amount_paid set not null,
  alter column status set not null,
  alter column expires_at set not null,
  alter column bundle_category set not null,
  alter column bundle_expires_at set not null,
  alter column expires_at drop default;

create unique index if not exists driver_bundles_purchase_uidx
  on public.driver_bundles(purchase_id)
  where purchase_id is not null;

do $$
declare
  policy record;
begin
  for policy in
    select tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('bundle_prices', 'bundle_purchases', 'driver_bundles')
  loop
    execute format('drop policy if exists %I on public.%I', policy.policyname, policy.tablename);
  end loop;
end
$$;

alter table public.bundle_prices enable row level security;
alter table public.bundle_purchases enable row level security;
alter table public.driver_bundles enable row level security;

revoke all on public.bundle_prices, public.bundle_purchases, public.driver_bundles from anon;
revoke insert, update, delete on public.bundle_purchases, public.driver_bundles from authenticated;
grant select, insert, update, delete on public.bundle_prices to authenticated;
grant select on public.bundle_purchases, public.driver_bundles to authenticated;
grant all on public.bundle_prices, public.bundle_purchases, public.driver_bundles to service_role;

create policy bundle_prices_read_active on public.bundle_prices for select to authenticated
  using (is_active or public.is_admin());
create policy bundle_prices_admin_manage on public.bundle_prices for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy bundle_purchases_driver_read on public.bundle_purchases for select to authenticated
  using (driver_id = auth.uid() or public.is_admin());
create policy driver_bundles_driver_read on public.driver_bundles for select to authenticated
  using (driver_id = auth.uid() or public.is_admin());

create or replace function public.activate_paid_bundle_purchase(p_reference text, p_transaction_id bigint)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  purchase public.bundle_purchases%rowtype;
  new_bundle_id uuid;
  expiry timestamptz;
begin
  select * into purchase
  from public.bundle_purchases
  where paystack_reference = p_reference
  for update;
  if not found then raise exception 'Bundle purchase reference not found'; end if;
  if purchase.status = 'paid' then
    if purchase.paystack_transaction_id is distinct from p_transaction_id then
      raise exception 'Reference already paid with a different transaction';
    end if;
    return purchase.activated_bundle_id;
  end if;
  if purchase.status <> 'pending' then raise exception 'Bundle purchase is not pending'; end if;
  if purchase.trips <= 0 or purchase.valid_days <= 0
    or purchase.category not in ('buddy_lite', 'buddy_plus', 'buddy_max')
    or purchase.amount <= 0 then
    raise exception 'Bundle purchase configuration is invalid';
  end if;

  expiry := now() + make_interval(days => purchase.valid_days);
  update public.bundle_purchases
  set status = 'paid', paid_at = now(), paystack_transaction_id = p_transaction_id
  where id = purchase.id;

  insert into public.driver_bundles (
    driver_id, purchase_id, bundle_id, category, bundle_category, trips_total,
    trips_remaining, price, amount_paid, status, payment_reference, expires_at, bundle_expires_at
  ) values (
    purchase.driver_id, purchase.id, purchase.bundle_price_id, purchase.category, purchase.category,
    purchase.trips, purchase.trips, purchase.amount, purchase.amount, 'active',
    purchase.paystack_reference, expiry, expiry
  ) returning id into new_bundle_id;

  update public.bundle_purchases set activated_bundle_id = new_bundle_id where id = purchase.id;
  return new_bundle_id;
end;
$$;

revoke all on function public.activate_paid_bundle_purchase(text, bigint) from public, anon, authenticated;
grant execute on function public.activate_paid_bundle_purchase(text, bigint) to service_role;
