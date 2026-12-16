create table public.tasks (
  id uuid primary key,
  user_id uuid not null default auth.uid()
    references auth.users(id) on delete cascade,
  text text not null,
  priority text not null,
  category text not null,
  due_date date,
  completed boolean not null default false,
  completed_at timestamptz,
  time_estimate text,
  created_at timestamptz not null default now(),
  revision integer not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

alter table public.tasks enable row level security;

create policy "own rows" on public.tasks
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

  revoke all on public.tasks from anon, authenticated;
grant select, insert, update on public.tasks to authenticated;