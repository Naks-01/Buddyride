drop policy if exists "rides_participant_cancel_update" on public.rides;

create policy "rides_participant_cancel_update" on public.rides
for update to authenticated
using (
  (auth.uid() = passenger_id or auth.uid() = driver_id)
  and status not in ('completed', 'cancelled')
)
with check (
  (auth.uid() = passenger_id or auth.uid() = driver_id)
  and status = 'cancelled'
);
