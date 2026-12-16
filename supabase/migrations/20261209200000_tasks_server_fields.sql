create function public.tasks_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.revision   := 1;
    new.updated_at := now();
  else
    new.id         := old.id;
    new.user_id    := old.user_id;
    new.created_at := old.created_at;
    new.revision   := old.revision + 1;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

create trigger tasks_before_write
before insert or update on public.tasks
for each row execute function public.tasks_before_write();