alter table public.profiles
  alter column rating drop default,
  alter column rating drop not null;

update public.profiles profile
set rating = null
where not exists (
    select 1
    from public.ratings rating
    where rating.to_user_id = profile.id
  )
  and not exists (
    select 1
    from public.ride_ratings rating
    where (rating.driver_id = profile.id and rating.passenger_rating is not null)
       or (rating.passenger_id = profile.id and rating.driver_rating is not null)
  );

do $$
declare
  function_definition text;
begin
  if to_regprocedure('public.guard_profile_changes()') is null then
    raise exception 'Expected public.guard_profile_changes() before removing the unrated profile default';
  end if;

  select pg_get_functiondef('public.guard_profile_changes()'::regprocedure)
  into function_definition;

  if position('new.rating := 5.00;' in function_definition) = 0 then
    raise exception 'Could not find the hardcoded unrated profile rating in public.guard_profile_changes()';
  end if;

  execute replace(function_definition, 'new.rating := 5.00;', 'new.rating := null;');
end;
$$;
