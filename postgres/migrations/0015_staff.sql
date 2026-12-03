-- Stage 5: employees. A card for everyone who works in the company, with or without a login;
-- login by phone; a one-time link on which the employee sets the password themselves.
--
--   * users: a login is an email, a phone (+996…) or both;
--   * profiles: access to the company; disabled_at closes it at once on every device;
--   * employees: the card; user_id links it to the login when the employee has one;
--   * staff_invites: one-time links (48 hours) to set the password, stored only as a hash.

-- 1. Login by phone. The owner registers with an email; employees log in with their phone.
alter table users alter column email drop not null;
alter table users add column phone text;
alter table users add column last_login_at timestamptz;
alter table users add constraint users_phone_format check (phone is null or phone ~ '^\+[0-9]{8,15}$');
alter table users add constraint users_phone_key unique (phone);
alter table users add constraint users_login_present check (email is not null or phone is not null);

-- 2. Access to the company. An employee's profile has no email when they log in by phone.
alter table profiles alter column email drop not null;
alter table profiles add column disabled_at timestamptz;
alter table profiles add constraint profiles_owner_enabled check (not (role = 'owner' and disabled_at is not null));
alter table profiles add constraint profiles_company_user_key unique (company_id, user_id);

-- 3. Employees.
create table employees (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  full_name text not null check (char_length(full_name) between 1 and 120 and full_name = btrim(full_name)),
  -- +996555123456; the login of an employee who logs in by phone.
  phone text check (phone is null or phone ~ '^\+[0-9]{8,15}$'),
  position text check (position is null or (char_length(position) between 1 and 80 and position = btrim(position))),
  -- «Своя точка»: put into new documents by default.
  warehouse_id uuid,
  -- Documents and sales only at the own point; stock of every point is still visible.
  own_point_only boolean not null default false,
  hired_on date,
  -- Set when the employee is fired; the card, documents and payments stay.
  fired_on date,
  comment text check (comment is null or char_length(comment) <= 1000),
  -- The login, when the employee has one. Its profile is in the same company.
  user_id uuid unique,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint employees_company_id_id_key unique (company_id, id),
  constraint employees_warehouse_fkey foreign key (company_id, warehouse_id) references warehouses(company_id, id),
  constraint employees_profile_fkey foreign key (company_id, user_id)
    references profiles(company_id, user_id) on delete set null (user_id),
  constraint employees_own_point_needs_point check (not own_point_only or warehouse_id is not null),
  constraint employees_fired_after_hired check (fired_on is null or hired_on is null or fired_on >= hired_on)
);

create unique index employees_company_phone_key on employees(company_id, phone) where phone is not null;
create index employees_company_name_idx on employees(company_id, full_name);

create trigger employees_set_updated_at
  before update on employees
  for each row execute function set_updated_at();

-- 4. One-time links to set the password. Only the hash of the link is kept.
create table staff_invites (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  employee_id uuid not null,
  -- The role of a new login; null when the link only sets a new password for an existing login.
  role text check (role in ('admin', 'manager', 'seller', 'storekeeper', 'cashier', 'accountant', 'hr')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  revoked_at timestamptz,
  constraint staff_invites_employee_fkey foreign key (company_id, employee_id)
    references employees(company_id, id) on delete cascade,
  constraint staff_invites_used_or_revoked check (used_at is null or revoked_at is null),
  constraint staff_invites_expires_after_created check (expires_at > created_at)
);

-- At most one link in force per employee: a new link revokes the old one.
create unique index staff_invites_open_key on staff_invites(employee_id) where used_at is null and revoked_at is null;
create index staff_invites_company_idx on staff_invites(company_id, employee_id);

-- 5. A card for everyone who already has access: the owner and those added before this stage.
insert into employees (company_id, full_name, position, hired_on, user_id, created_at)
select
  p.company_id,
  left(coalesce(nullif(btrim(p.full_name), ''), split_part(u.email, '@', 1), 'Сотрудник'), 120),
  case p.role
    when 'owner' then 'Владелец'
    when 'admin' then 'Администратор'
    when 'manager' then 'Менеджер продаж'
    when 'seller' then 'Продавец'
    when 'storekeeper' then 'Кладовщик'
    when 'cashier' then 'Кассир'
    when 'accountant' then 'Бухгалтер'
    else 'HR'
  end,
  p.created_at::date,
  p.user_id,
  p.created_at
from profiles p
join users u on u.id = p.user_id
where not exists (select 1 from employees e where e.user_id = p.user_id);
