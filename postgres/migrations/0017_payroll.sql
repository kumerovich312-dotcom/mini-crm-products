-- Stage 7: payroll. How each employee is paid, the timesheet, the month's calculation and payouts.
--
--   * salary_schemes — how an employee is paid from a month on: оклад, за выход, процент от выручки,
--     сдельно (salary_scheme_pieces), the usual advance. A new version starts from a later month;
--     closed months keep what they were calculated with;
--   * timesheet_days — the timesheet: only days set by hand. A day with a cash shift the employee
--     opened is a выход by itself (the shift is in money), unless a day here says otherwise;
--   * payroll_lines — премии, штрафы и удержания, сдельная работа and corrections of closed months;
--   * payroll_payments — salary and advances paid: each is a money «расход» with the system
--     category «Зарплата»; a cancelled operation no longer counts as paid;
--   * payroll_periods, payroll_statements — closed months with what was calculated for each employee.
--     A closed month's timesheet, lines and schemes do not change; a correction goes to the next month.

-- 1. The system category «Зарплата»: payouts go to it, always with the employee.
alter table money_categories drop constraint money_categories_system_key;
alter table money_categories add constraint money_categories_system_key check (
  system_key is null
  or (system_key in ('opening', 'cash_surplus', 'supplier_refund') and direction = 'in')
  or (system_key in ('supplier_payment', 'cash_shortage', 'salary') and direction = 'out')
);

create or replace function money_seed_company(p_company uuid)
returns void
language plpgsql
as $$
begin
  insert into money_accounts (company_id, kind)
  values (p_company, 'cashless'), (p_company, 'bank')
  on conflict do nothing;

  insert into payment_methods (company_id, name, place, income_only, sort_order)
  values
    (p_company, 'Наличные', 'cash', false, 1),
    (p_company, 'Карта (терминал)', 'cashless', true, 2),
    (p_company, 'MKassa', 'cashless', false, 3),
    (p_company, 'Перевод по номеру', 'cashless', false, 4),
    (p_company, 'QR-оплата', 'cashless', true, 5),
    (p_company, 'Элсом', 'cashless', false, 6),
    (p_company, 'O!Деньги', 'cashless', false, 7),
    (p_company, 'Банковский перевод', 'bank', false, 8)
  on conflict do nothing;

  -- A company's own «Зарплата» becomes the system one (its old operations keep it).
  update money_categories
  set system_key = 'salary', hidden_at = null
  where company_id = p_company and direction = 'out' and lower(name) = 'зарплата' and system_key is null
    and not exists (select 1 from money_categories c where c.company_id = p_company and c.system_key = 'salary');

  insert into money_categories (company_id, direction, name, system_key, sort_order)
  values
    (p_company, 'in', 'Выручка магазина', null, 1),
    (p_company, 'in', 'Вложения владельца', null, 2),
    (p_company, 'in', 'Прочий приход', null, 3),
    (p_company, 'in', 'Начальный остаток', 'opening', 90),
    (p_company, 'in', 'Излишек кассы', 'cash_surplus', 91),
    (p_company, 'in', 'Возврат от поставщика', 'supplier_refund', 92),
    (p_company, 'out', 'Оплата поставщику', 'supplier_payment', 0),
    (p_company, 'out', 'Зарплата', 'salary', 0),
    (p_company, 'out', 'Аренда', null, 1),
    (p_company, 'out', 'Доставка и такси', null, 2),
    (p_company, 'out', 'Реклама', null, 3),
    (p_company, 'out', 'Хозрасходы', null, 4),
    (p_company, 'out', 'Налоги и сборы', null, 5),
    (p_company, 'out', 'Изъятие владельца', null, 6),
    (p_company, 'out', 'Прочий расход', null, 7),
    (p_company, 'out', 'Недостача кассы', 'cash_shortage', 91)
  on conflict do nothing;
end;
$$;

select money_seed_company(id) from companies;

-- The operation rules of 0016, plus: a salary payout names the employee, and a reversal repeats it.
create or replace function money_operations_before_insert()
returns trigger
language plpgsql
as $$
declare
  acc money_accounts%rowtype;
  method payment_methods%rowtype;
  cat money_categories%rowtype;
  orig money_operations%rowtype;
begin
  if new.number is null then
    insert into money_operation_counters (company_id, last_number)
    values (new.company_id, 1)
    on conflict (company_id) do update set last_number = money_operation_counters.last_number + 1
    returning last_number into new.number;
  end if;

  if new.reverses_id is not null then
    select * into orig from money_operations where id = new.reverses_id and company_id = new.company_id;
    if not found or orig.reverses_id is not null
       or orig.kind <> new.kind or orig.amount <> new.amount or orig.account_id <> new.account_id
       or orig.to_account_id is distinct from new.to_account_id
       or orig.method_id is distinct from new.method_id
       or orig.category_id is distinct from new.category_id
       or orig.supplier_id is distinct from new.supplier_id
       or orig.employee_id is distinct from new.employee_id then
      raise exception using errcode = 'check_violation', message = 'money_reversal_mismatch';
    end if;
    return new;
  end if;

  if new.kind <> 'transfer' then
    select * into acc from money_accounts where id = new.account_id and company_id = new.company_id;
    select * into method from payment_methods where id = new.method_id and company_id = new.company_id;
    select * into cat from money_categories where id = new.category_id and company_id = new.company_id;
    if method.place is distinct from acc.kind then
      raise exception using errcode = 'check_violation', message = 'money_method_place';
    end if;
    if method.income_only and new.kind <> 'in' then
      raise exception using errcode = 'check_violation', message = 'money_method_income_only';
    end if;
    if cat.direction is distinct from new.kind then
      raise exception using errcode = 'check_violation', message = 'money_category_direction';
    end if;
    if cat.system_key in ('supplier_payment', 'supplier_refund') and new.supplier_id is null then
      raise exception using errcode = 'check_violation', message = 'money_supplier_required';
    end if;
    if cat.system_key = 'salary' and new.employee_id is null then
      raise exception using errcode = 'check_violation', message = 'money_employee_required';
    end if;
  end if;
  return new;
end;
$$;

-- 2. How an employee is paid. The parts add up; a version works from its month until the next one.
create table salary_schemes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  employee_id uuid not null,
  -- The first day of the month the version starts with.
  valid_from date not null check (extract(day from valid_from) = 1),
  -- Оклад за месяц: by calendar days; days «Н» and days before hiring or after firing are not paid.
  monthly numeric(14, 2) check (monthly > 0),
  -- За выход: per day worked.
  day_rate numeric(14, 2) check (day_rate > 0),
  -- Процент от выручки: income operations of this category.
  percent numeric(5, 2) check (percent > 0 and percent <= 100),
  -- point — the point's revenue on the days the employee worked; all — every point, the whole month.
  percent_base text check (percent_base in ('point', 'all')),
  percent_point_id uuid,
  percent_category_id uuid,
  -- The usual advance, offered in «Выплатить аванс».
  advance numeric(14, 2) check (advance > 0),
  updated_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint salary_schemes_company_id_id_key unique (company_id, id),
  constraint salary_schemes_employee_month_key unique (company_id, employee_id, valid_from),
  constraint salary_schemes_employee_fk foreign key (company_id, employee_id) references employees(company_id, id) on delete cascade,
  constraint salary_schemes_point_fk foreign key (company_id, percent_point_id) references warehouses(company_id, id),
  constraint salary_schemes_category_fk foreign key (company_id, percent_category_id) references money_categories(company_id, id),
  constraint salary_schemes_percent_parts check (
    (percent is null) = (percent_base is null)
    and (percent is null) = (percent_category_id is null)
    and (percent_base = 'point') is not distinct from (percent_point_id is not null)
    and (percent_base is not null or percent_point_id is null)
  )
);

create trigger salary_schemes_set_updated_at
  before update on salary_schemes
  for each row execute function set_updated_at();

-- Сдельно: named work with its rate. The quantity goes into the month's calculation.
create table salary_scheme_pieces (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  scheme_id uuid not null,
  name text not null check (char_length(name) between 1 and 80 and name = btrim(name)),
  rate numeric(14, 2) not null check (rate > 0),
  sort_order integer not null default 0,
  constraint salary_scheme_pieces_scheme_fk foreign key (company_id, scheme_id) references salary_schemes(company_id, id) on delete cascade
);

create unique index salary_scheme_pieces_name_key on salary_scheme_pieces(scheme_id, lower(name));

-- 3. The timesheet: days set by hand.
create table timesheet_days (
  company_id uuid not null references companies(id) on delete cascade,
  employee_id uuid not null,
  day date not null,
  -- work — выход, off — выходной, unpaid — Н (без оплаты), sick — Б (больничный), vacation — О (отпуск).
  code text not null check (code in ('work', 'off', 'unpaid', 'sick', 'vacation')),
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (company_id, employee_id, day),
  constraint timesheet_days_employee_fk foreign key (company_id, employee_id) references employees(company_id, id) on delete cascade
);

create index timesheet_days_month_idx on timesheet_days(company_id, day);

-- 4. Премии, штрафы, сдельно and corrections of closed months, by month.
create table payroll_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  employee_id uuid not null,
  month date not null check (extract(day from month) = 1),
  -- bonus — премия, fine — штраф или удержание, piece — сдельно, correction — поправка за закрытый месяц.
  kind text not null check (kind in ('bonus', 'fine', 'piece', 'correction')),
  -- Signed: a fine takes away, a correction either way.
  amount numeric(14, 2) not null check (amount <> 0),
  piece_name text check (piece_name is null or (char_length(piece_name) between 1 and 80 and piece_name = btrim(piece_name))),
  quantity numeric(14, 3) check (quantity > 0),
  rate numeric(14, 2) check (rate > 0),
  -- A deduction for the shortage of this cash shift.
  shift_id uuid,
  -- The closed month a correction is for.
  for_month date check (for_month is null or extract(day from for_month) = 1),
  comment text check (comment is null or (char_length(comment) between 1 and 300 and comment = btrim(comment))),
  created_by uuid references users(id) on delete set null,
  created_by_name text not null check (char_length(created_by_name) between 1 and 200),
  created_at timestamptz not null default now(),
  constraint payroll_lines_company_id_id_key unique (company_id, id),
  constraint payroll_lines_employee_fk foreign key (company_id, employee_id) references employees(company_id, id) on delete cascade,
  constraint payroll_lines_shift_fk foreign key (company_id, shift_id) references cash_shifts(company_id, id),
  constraint payroll_lines_sign check (
    (kind in ('bonus', 'piece') and amount > 0) or (kind = 'fine' and amount < 0) or kind = 'correction'
  ),
  constraint payroll_lines_piece check (
    (kind = 'piece') = (piece_name is not null)
    and (kind = 'piece') = (quantity is not null)
    and (kind = 'piece') = (rate is not null)
    and (kind <> 'piece' or amount = round(quantity * rate, 2))
  ),
  constraint payroll_lines_shift check (shift_id is null or kind = 'fine'),
  constraint payroll_lines_correction check ((kind = 'correction') = (for_month is not null) and (for_month is null or for_month < month)),
  constraint payroll_lines_reason check (kind not in ('fine', 'correction') or comment is not null)
);

create index payroll_lines_month_idx on payroll_lines(company_id, month, employee_id);
-- A shift's shortage is deducted once.
create unique index payroll_lines_shift_key on payroll_lines(company_id, shift_id) where shift_id is not null;

-- 5. Salary and advances paid: the money operation of each.
create table payroll_payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  employee_id uuid not null,
  -- The month it is for: «Зарплата за ноябрь», «Аванс за декабрь».
  month date not null check (extract(day from month) = 1),
  kind text not null check (kind in ('advance', 'salary')),
  amount numeric(14, 2) not null check (amount > 0),
  operation_id uuid not null,
  created_at timestamptz not null default now(),
  constraint payroll_payments_operation_key unique (operation_id),
  constraint payroll_payments_employee_fk foreign key (company_id, employee_id) references employees(company_id, id),
  constraint payroll_payments_operation_fk foreign key (company_id, operation_id) references money_operations(company_id, id)
);

create index payroll_payments_employee_idx on payroll_payments(company_id, employee_id, month);

-- A payout stays as it was paid: cancelling it is cancelling its money operation.
create or replace function payroll_payments_protect()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from companies where id = old.company_id) then
    return old;
  end if;
  raise exception using errcode = 'check_violation', message = 'payroll_payment_locked';
end;
$$;

create trigger payroll_payments_protect
  before update or delete on payroll_payments
  for each row execute function payroll_payments_protect();

-- 6. Closed months and what was calculated in them.
create table payroll_periods (
  company_id uuid not null references companies(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  accrued numeric(14, 2) not null,
  paid numeric(14, 2) not null,
  -- What was left to pay at closing, earlier months included; it carries over.
  debt numeric(14, 2) not null,
  closed_at timestamptz not null default now(),
  closed_by uuid references users(id) on delete set null,
  closed_by_name text not null check (char_length(closed_by_name) between 1 and 200),
  primary key (company_id, month)
);

create table payroll_statements (
  company_id uuid not null,
  month date not null,
  employee_id uuid not null,
  accrued numeric(14, 2) not null,
  -- The calculation as it was at closing: lines with explanations, timesheet totals.
  details jsonb not null,
  primary key (company_id, month, employee_id),
  constraint payroll_statements_period_fk foreign key (company_id, month) references payroll_periods(company_id, month) on delete cascade,
  constraint payroll_statements_employee_fk foreign key (company_id, employee_id) references employees(company_id, id) on delete cascade
);

-- Months close in order; a closed month stays closed.
create or replace function payroll_periods_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from payroll_periods p where p.company_id = new.company_id and p.month > new.month) then
      raise exception using errcode = 'check_violation', message = 'payroll_month_order';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' and not exists (select 1 from companies where id = old.company_id) then
    return old;
  end if;
  raise exception using errcode = 'check_violation', message = 'payroll_month_closed';
end;
$$;

create trigger payroll_periods_guard
  before insert or update or delete on payroll_periods
  for each row execute function payroll_periods_guard();

-- What a closed month was calculated with does not change: its timesheet, lines and schemes.
create or replace function payroll_month_is_closed(p_company uuid, p_month date)
returns boolean
language sql
stable
as $$
  select exists (
    select 1 from payroll_periods p where p.company_id = p_company and p.month >= date_trunc('month', p_month)::date
  ) and exists (select 1 from companies where id = p_company);
$$;

-- The trigger argument names the column with the date: day, month or valid_from.
create or replace function payroll_frozen_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op <> 'INSERT' and payroll_month_is_closed(old.company_id, (to_jsonb(old) ->> tg_argv[0])::date) then
    raise exception using errcode = 'check_violation', message = 'payroll_month_closed';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if payroll_month_is_closed(new.company_id, (to_jsonb(new) ->> tg_argv[0])::date) then
    raise exception using errcode = 'check_violation', message = 'payroll_month_closed';
  end if;
  return new;
end;
$$;

create trigger timesheet_days_frozen
  before insert or update or delete on timesheet_days
  for each row execute function payroll_frozen_guard('day');

create trigger payroll_lines_frozen
  before insert or update or delete on payroll_lines
  for each row execute function payroll_frozen_guard('month');

create trigger salary_schemes_frozen
  before insert or update or delete on salary_schemes
  for each row execute function payroll_frozen_guard('valid_from');
