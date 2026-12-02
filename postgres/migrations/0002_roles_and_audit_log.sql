-- Stage 0: roles for the whole business and an append-only action log.

-- Roles. The old "member" could create and edit products, which is what a sales manager does now.
alter table profiles drop constraint if exists profiles_role_check;
update profiles set role = 'manager' where role = 'member';
alter table profiles
  add constraint profiles_role_check
  check (role in ('owner', 'admin', 'manager', 'storekeeper', 'cashier', 'accountant'));

-- Action log: who changed what and when. Rows are never edited; the actor is a copy
-- (no foreign key) so the log stays readable after a user is removed.
create table if not exists audit_log (
  id bigint generated always as identity primary key,
  company_id uuid not null references companies(id) on delete cascade,
  actor_user_id uuid,
  actor_name text not null,
  action text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  entity_type text not null,
  entity_id text,
  summary text not null check (length(summary) between 1 and 500),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_log_company_id_idx on audit_log(company_id, id desc);
create index if not exists audit_log_company_entity_idx on audit_log(company_id, entity_type, entity_id);

-- Updates are refused. Deletes are refused too, except the cascade that removes a whole company.
create or replace function audit_log_protect()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from companies where id = old.company_id) then
    return old;
  end if;
  raise exception 'audit_log is append-only';
end;
$$;

drop trigger if exists audit_log_protect on audit_log;
create trigger audit_log_protect
  before update or delete on audit_log
  for each row execute function audit_log_protect();
