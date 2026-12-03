alter table public.rides
  add column if not exists rated boolean not null default false;