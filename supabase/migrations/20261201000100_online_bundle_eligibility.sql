-- Enforce driver availability against current approval, document and bundle state.
create or replace function public.enforce_driver_status_eligibility()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  driver_profile public.profiles%rowtype;
  required_document_count integer;
  driver_category text;
  available_credits integer;
begin
  if new.is_online is not true then
    return new;
  end if;
  if auth.uid() is null or auth.uid() <> new.driver_id then
    raise exception 'Only the signed-in driver can change their availability';
  end if;

  select * into driver_profile from public.profiles where id = new.driver_id;
  if not found or driver_profile.role <> 'driver' or driver_profile.is_banned
    or driver_profile.is_verified is not true
    or driver_profile.verification_status <> 'approved' then
    raise exception 'Driver approval is required before going online';
  end if;

  select count(distinct doc_type) into required_document_count
  from public.driver_documents
  where driver_id = new.driver_id
    and doc_type = any(array[
      'sa_id', 'drivers_license', 'prdp', 'profile_photo', 'selfie',
      'vehicle_registration', 'license_disc', 'vehicle_photo_1',
      'vehicle_photo_2', 'vehicle_photo_3', 'vehicle_photo_4',
      'vehicle_interior_photo_1', 'vehicle_interior_photo_2',
      'huru_criminal_check', 'vehicle_inspection_report'
    ])
    and status = 'APPROVED'
    and nullif(btrim(file_url), '') is not null
    and (
      doc_type not in ('drivers_license', 'prdp', 'license_disc', 'huru_criminal_check', 'vehicle_inspection_report')
      or (expiry_date is not null and expiry_date >= current_date)
    );
  if required_document_count <> 15 then
    raise exception 'All required driver documents must remain approved and current';
  end if;

  select coalesce(v.ride_type, driver_profile.ride_type) into driver_category
  from public.profiles p
  left join public.driver_vehicles v on v.driver_id = p.id
  where p.id = new.driver_id;
  select coalesce(sum(trips_remaining), 0)::integer into available_credits
  from public.driver_bundles
  where driver_id = new.driver_id
    and category = driver_category
    and status = 'active'
    and expires_at > now()
    and trips_remaining > 0;
  if available_credits <= 0 then
    raise exception 'An active trip bundle is required before going online';
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_driver_status_eligibility on public.driver_status;
create trigger enforce_driver_status_eligibility
before insert or update of is_online on public.driver_status
for each row execute function public.enforce_driver_status_eligibility();

-- Explicitly keep browser profile updates from promoting accounts.
create or replace function public.prevent_profile_role_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role is distinct from old.role
    and auth.uid() is not null
    and not public.is_admin() then
    raise exception 'Only an admin can change a profile role';
  end if;
  return new;
end;
$$;

drop trigger if exists prevent_profile_role_change on public.profiles;
create trigger prevent_profile_role_change
before update of role on public.profiles
for each row execute function public.prevent_profile_role_change();
