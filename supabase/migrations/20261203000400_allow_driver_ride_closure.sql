do $$
declare
  function_definition text;
  original_clause text;
  updated_clause text;
begin
  function_definition := pg_get_functiondef('public.guard_ride_changes()'::regprocedure);
  original_clause := 'or new.status not in (''accepted'',''arrived'',''driver_arrived'',''in_progress'',''picked_up'',''en_route'',''completed'',''cancelled'')';
  updated_clause := 'or new.status not in (''accepted'',''arrived'',''driver_arrived'',''in_progress'',''picked_up'',''en_route'',''completed'',''rated'',''closed'',''cancelled'')';
  if position(updated_clause in function_definition) = 0 then
    if position(original_clause in function_definition) = 0 then
      raise exception 'Could not locate driver ride status guard to update';
    end if;
    function_definition := replace(function_definition, original_clause, updated_clause);
  end if;

  original_clause := 'or (new.status = ''completed'' and old.status not in (''in_progress'',''picked_up'',''en_route''))';
  updated_clause := original_clause
    || E'\n      or (new.status = ''closed'' and (old.status not in (''completed'',''rated'') or new.rated is not true))'
    || E'\n      or (new.rated is distinct from old.rated and not (new.status = ''closed'' and old.status in (''completed'',''rated'') and new.rated is true))';
  if position('new.rated is distinct from old.rated' in function_definition) = 0 then
    if position(original_clause in function_definition) = 0 then
      raise exception 'Could not locate completed ride guard to update';
    end if;
    function_definition := replace(function_definition, original_clause, updated_clause);
  end if;
  execute function_definition;

  function_definition := pg_get_functiondef('public.enforce_ride_status_transition()'::regprocedure);
  original_clause := 'or (old.status = ''in_progress'' and new.status = ''completed'')';
  updated_clause := 'old.status in (''completed'', ''rated'') and new.status = ''closed'' and new.rated is true';
  if position(updated_clause in function_definition) = 0 then
    if position(original_clause in function_definition) = 0 then
      raise exception 'Could not locate ride status transition guard to update';
    end if;
    function_definition := replace(
      function_definition,
      original_clause,
      original_clause || E'\n    or (' || updated_clause || ')'
    );
  end if;
  execute function_definition;

  function_definition := pg_get_functiondef('public.enforce_ride_state_machine()'::regprocedure);
  original_clause := '  elsif new.status = ''cancelled''';
  updated_clause := '  elsif old.status in (''completed'', ''rated'') and new.status = ''closed'' and actor_id = old.driver_id and new.rated is true then';
  if position(updated_clause in function_definition) = 0 then
    if position(original_clause in function_definition) = 0 then
      raise exception 'Could not locate strict ride state machine cancellation branch';
    end if;
    function_definition := replace(
      function_definition,
      original_clause,
      updated_clause || E'\n    null;' || E'\n' || original_clause
    );
  end if;
  execute function_definition;

  execute $function$
    create or replace function public.get_ride_passenger_identity(p_ride_id uuid)
    returns table(full_name text, email text)
    language plpgsql
    security definer
    set search_path = public, pg_temp
    as $body$
    begin
      if auth.uid() is null or not exists (
        select 1 from public.rides
        where id = p_ride_id and driver_id = auth.uid()
      ) then
        raise exception 'Only the assigned driver can view passenger details';
      end if;

      return query
      select passenger.full_name, passenger.email
      from public.rides ride
      join public.profiles passenger on passenger.id = ride.passenger_id
      where ride.id = p_ride_id and ride.driver_id = auth.uid();
    end;
    $body$;
  $function$;
  revoke all on function public.get_ride_passenger_identity(uuid) from public;
  grant execute on function public.get_ride_passenger_identity(uuid) to authenticated;
end;
$$;
