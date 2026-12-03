insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('safety-selfies', 'safety-selfies', false, 10485760, array['image/jpeg', 'image/png', 'image/webp']),
  ('passenger-ids', 'passenger-ids', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update
set name = excluded.name,
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists buddyride_profile_safety_selfies_select on storage.objects;
create policy buddyride_profile_safety_selfies_select on storage.objects
for select to authenticated using (
  bucket_id = 'safety-selfies'
  and (
    (storage.foldername(name))[1] = auth.uid()::text
    or public.is_admin()
  )
);

drop policy if exists buddyride_profile_safety_selfies_insert on storage.objects;
create policy buddyride_profile_safety_selfies_insert on storage.objects
for insert to authenticated with check (
  bucket_id = 'safety-selfies'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists buddyride_profile_safety_selfies_update on storage.objects;
create policy buddyride_profile_safety_selfies_update on storage.objects
for update to authenticated
using (
  bucket_id = 'safety-selfies'
  and (storage.foldername(name))[1] = auth.uid()::text
)
with check (
  bucket_id = 'safety-selfies'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists buddyride_profile_safety_selfies_delete on storage.objects;
create policy buddyride_profile_safety_selfies_delete on storage.objects
for delete to authenticated using (
  bucket_id = 'safety-selfies'
  and (
    (storage.foldername(name))[1] = auth.uid()::text
    or public.is_admin()
  )
);

drop policy if exists buddyride_profile_passenger_ids_select on storage.objects;
create policy buddyride_profile_passenger_ids_select on storage.objects
for select to authenticated using (
  bucket_id = 'passenger-ids'
  and (
    (storage.foldername(name))[1] = auth.uid()::text
    or public.is_admin()
  )
);

drop policy if exists buddyride_profile_passenger_ids_insert on storage.objects;
create policy buddyride_profile_passenger_ids_insert on storage.objects
for insert to authenticated with check (
  bucket_id = 'passenger-ids'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists buddyride_profile_passenger_ids_update on storage.objects;
create policy buddyride_profile_passenger_ids_update on storage.objects
for update to authenticated
using (
  bucket_id = 'passenger-ids'
  and (storage.foldername(name))[1] = auth.uid()::text
)
with check (
  bucket_id = 'passenger-ids'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists buddyride_profile_passenger_ids_delete on storage.objects;
create policy buddyride_profile_passenger_ids_delete on storage.objects
for delete to authenticated using (
  bucket_id = 'passenger-ids'
  and (
    (storage.foldername(name))[1] = auth.uid()::text
    or public.is_admin()
  )
);

create or replace function public.verify_passenger_safety(
  p_method text,
  p_id_number text default null,
  p_id_document_url text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  caller_id uuid := auth.uid();
  selfie_value text;
  selfie_path text;
  id_value text;
  id_path text;
  previous_profile_update_setting text;
begin
  if caller_id is null then raise exception 'Authentication required'; end if;
  if p_method is distinct from 'id_both' then raise exception 'Both ID number and ID document are required'; end if;
  if p_id_number is null or btrim(p_id_number) = '' then raise exception 'An ID or passport number is required'; end if;
  if btrim(p_id_number) ~ '^[0-9]{13}$'
    and not public.is_valid_sa_id_number(btrim(p_id_number)) then
    raise exception 'Invalid South African ID number';
  end if;
  if p_id_document_url is null or btrim(p_id_document_url) = '' then
    raise exception 'A photo of your ID or passport is required';
  end if;

  select selfie_url into selfie_value
  from public.profiles
  where id = caller_id and role = 'passenger'
  for update;
  if not found then raise exception 'Passenger account required'; end if;
  if selfie_value is null or btrim(selfie_value) = '' then raise exception 'A live selfie is required'; end if;

  if selfie_value like 'safety-selfies:%' then
    selfie_path := split_part(selfie_value, ':', 2);
  elsif selfie_value like 'passenger-photos:%' then
    selfie_path := split_part(selfie_value, ':', 2);
  elsif position('/safety-selfies/' in selfie_value) > 0 then
    selfie_path := regexp_replace(selfie_value, '^.*?/safety-selfies/', '');
  elsif position('/passenger-photos/' in selfie_value) > 0 then
    selfie_path := regexp_replace(selfie_value, '^.*?/passenger-photos/', '');
  else
    raise exception 'Selfie storage reference is invalid';
  end if;

  id_value := p_id_document_url;
  if id_value like 'passenger-ids:%' then
    id_path := split_part(id_value, ':', 2);
  elsif position('/passenger-ids/' in id_value) > 0 then
    id_path := regexp_replace(id_value, '^.*?/passenger-ids/', '');
  else
    raise exception 'ID document storage reference is invalid';
  end if;

  if selfie_path is null or selfie_path = ''
    or id_path is null or id_path = '' then
    raise exception 'Verification document storage path is invalid';
  end if;
  if selfie_path not like caller_id::text || '/%'
    or id_path not like caller_id::text || '/%' then
    raise exception 'Verification documents must belong to your own account';
  end if;
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'safety-selfies' and name = selfie_path
  ) then
    raise exception 'Selfie photo upload is missing from private storage';
  end if;
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'passenger-ids' and name = id_path
  ) then
    raise exception 'ID document upload is missing from private storage';
  end if;

  previous_profile_update_setting := current_setting('buddyride.internal_profile_update', true);
  perform set_config('buddyride.internal_profile_update', 'on', true);
  update public.profiles
  set id_verified = false,
      is_verified = false,
      verification_status = 'pending_verification',
      id_number = btrim(p_id_number),
      id_document_url = p_id_document_url,
      id_verification_method = 'id_both'
  where id = caller_id;
  perform set_config('buddyride.internal_profile_update', coalesce(previous_profile_update_setting, 'off'), true);
exception when others then
  perform set_config('buddyride.internal_profile_update', coalesce(previous_profile_update_setting, 'off'), true);
  raise;
end;
$$;

revoke all on function public.verify_passenger_safety(text, text, text) from public;
grant execute on function public.verify_passenger_safety(text, text, text) to authenticated;
