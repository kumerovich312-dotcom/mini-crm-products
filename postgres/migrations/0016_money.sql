-- Stage 6: money. Where the money is, every move of it, cash shifts, suppliers and what we owe them.
--
--   * money_accounts — three places: наличные (a cash desk at each point), безналичные (card,
--     transfers, e-wallets in one balance) and расчётный счёт. The balance is kept by the database
--     and never goes below zero;
--   * payment_methods — how it was paid: Наличные, MKassa, карта… Each method leads to one place
--     and has no balance of its own; reports show how much went through it;
--   * money_categories — what the money was for: выручка, аренда… System ones are put by the system;
--   * money_operations — приход, расход, перевод. Never edited or deleted: a mistake is cancelled by
--     a reverse operation, and only an operation changes a balance;
--   * cash_shifts — a cash desk opened and closed with the cash counted; a difference becomes
--     «Излишек кассы» or «Недостача кассы»;
--   * suppliers — receipts and supplier returns point to them; the debt is counted:
--     opening debt + posted receipts − supplier returns − payments + money they gave back.

-- 1. Suppliers.
create table suppliers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200 and name = btrim(name)),
  phone text check (phone is null or (char_length(phone) between 1 and 40 and phone = btrim(phone))),
  contact text check (contact is null or (char_length(contact) between 1 and 120 and contact = btrim(contact))),
  -- Days to pay after a receipt (отсрочка); null — at once.
  payment_days integer check (payment_days between 0 and 365),
  -- Bank details, INN: free text.
  details text check (details is null or char_length(details) between 1 and 1000),
  comment text check (comment is null or char_length(comment) between 1 and 1000),
  -- Owed before the system was used: the oldest debt.
  opening_debt numeric(14, 2) not null default 0 check (opening_debt >= 0),
  opening_debt_on date,
  archived_at timestamptz,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint suppliers_company_id_id_key unique (company_id, id)
);

create unique index suppliers_company_name_key on suppliers(company_id, lower(name));

create trigger suppliers_set_updated_at
  before update on suppliers
  for each row execute function set_updated_at();

-- Receipts and supplier returns point to the supplier. The typed name stays as it was printed.
alter table stock_documents add column supplier_id uuid;
alter table stock_documents add constraint stock_documents_supplier_fk
  foreign key (company_id, supplier_id) references suppliers(company_id, id);
alter table stock_documents add constraint stock_documents_supplier_kind
  check (supplier_id is null or kind in ('receipt', 'supplier_return'));
create index stock_documents_supplier_idx on stock_documents(company_id, supplier_id) where supplier_id is not null;

-- Names typed in documents so far become suppliers (one per name, case aside).
insert into suppliers (company_id, name, created_at)
select company_id, (array_agg(supplier order by created_at))[1], min(created_at)
from stock_documents
where supplier is not null
group by company_id, lower(supplier);

-- Posted documents are locked (stock_documents_guard); linking them to the supplier changes nothing else.
alter table stock_documents disable trigger stock_documents_guard;
alter table stock_documents disable trigger stock_documents_set_updated_at;
update stock_documents d
set supplier_id = s.id
from suppliers s
where s.company_id = d.company_id and lower(s.name) = lower(d.supplier) and d.supplier is not null;
alter table stock_documents enable trigger stock_documents_set_updated_at;
alter table stock_documents enable trigger stock_documents_guard;

-- 2. Places of money.
create table money_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  -- cash — the cash desk of a point; cashless — card, transfers, e-wallets; bank — расчётный счёт.
  kind text not null check (kind in ('cash', 'cashless', 'bank')),
  warehouse_id uuid,
  balance numeric(14, 2) not null default 0 check (balance >= 0),
  -- Cash desk: those who work at it record operations only within an open shift.
  shifts_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint money_accounts_company_id_id_key unique (company_id, id),
  constraint money_accounts_warehouse_fk foreign key (company_id, warehouse_id) references warehouses(company_id, id),
  constraint money_accounts_point check ((kind = 'cash') = (warehouse_id is not null)),
  constraint money_accounts_shifts check (kind = 'cash' or not shifts_enabled)
);

create unique index money_accounts_desk_key on money_accounts(company_id, warehouse_id) where kind = 'cash';
create unique index money_accounts_place_key on money_accounts(company_id, kind) where kind <> 'cash';

create trigger money_accounts_set_updated_at
  before update on money_accounts
  for each row execute function set_updated_at();

-- The balance changes only by an operation (money_operations_apply); a place never changes its kind.
create or replace function money_accounts_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' and (new.kind <> old.kind or new.warehouse_id is distinct from old.warehouse_id) then
    raise exception using errcode = 'check_violation', message = 'money_via_operations';
  end if;
  if coalesce(current_setting('money.move', true), '') <> 'on'
     and ((tg_op = 'INSERT' and new.balance <> 0) or (tg_op = 'UPDATE' and new.balance is distinct from old.balance)) then
    raise exception using errcode = 'check_violation', message = 'money_via_operations';
  end if;
  return new;
end;
$$;

create trigger money_accounts_guard
  before insert or update on money_accounts
  for each row execute function money_accounts_guard();

-- 3. Payment methods: how it was paid. Each one leads to one place.
create table payment_methods (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60 and name = btrim(name)),
  -- cash — into the cash desk of the point; cashless; bank.
  place text not null check (place in ('cash', 'cashless', 'bank')),
  -- Only for приход: a card terminal, a QR code.
  income_only boolean not null default false,
  sort_order integer not null default 0,
  hidden_at timestamptz,
  created_at timestamptz not null default now(),
  constraint payment_methods_company_id_id_key unique (company_id, id),
  -- «Наличные» is the one way to the cash desks and is always there.
  constraint payment_methods_cash_fixed check (place <> 'cash' or (hidden_at is null and not income_only))
);

create unique index payment_methods_company_name_key on payment_methods(company_id, lower(name));
create unique index payment_methods_cash_key on payment_methods(company_id) where place = 'cash';

-- 4. Categories: what the money was for.
create table money_categories (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  name text not null check (char_length(name) between 1 and 60 and name = btrim(name)),
  -- Put by the system, never chosen by hand: opening balance, cash difference, supplier money.
  system_key text,
  sort_order integer not null default 0,
  hidden_at timestamptz,
  created_at timestamptz not null default now(),
  constraint money_categories_company_id_id_key unique (company_id, id),
  constraint money_categories_system_key check (
    system_key is null
    or (system_key in ('opening', 'cash_surplus', 'supplier_refund') and direction = 'in')
    or (system_key in ('supplier_payment', 'cash_shortage') and direction = 'out')
  ),
  constraint money_categories_system_visible check (system_key is null or hidden_at is null)
);

create unique index money_categories_company_name_key on money_categories(company_id, direction, lower(name));
create unique index money_categories_company_system_key on money_categories(company_id, system_key) where system_key is not null;

-- 5. Cash shifts.
create table cash_shifts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  account_id uuid not null,
  opened_at timestamptz not null default now(),
  opened_by uuid references users(id) on delete set null,
  opened_by_name text not null check (char_length(opened_by_name) between 1 and 200),
  -- At opening: what the desk held by the system and what was counted (a difference is an operation).
  opening_expected numeric(14, 2) not null check (opening_expected >= 0),
  opening_counted numeric(14, 2) not null check (opening_counted >= 0),
  closed_at timestamptz,
  closed_by uuid references users(id) on delete set null,
  closed_by_name text check (closed_by_name is null or char_length(closed_by_name) between 1 and 200),
  closing_expected numeric(14, 2) check (closing_expected >= 0),
  closing_counted numeric(14, 2) check (closing_counted >= 0),
  comment text check (comment is null or char_length(comment) between 1 and 500),
  constraint cash_shifts_company_id_id_key unique (company_id, id),
  constraint cash_shifts_account_fk foreign key (company_id, account_id) references money_accounts(company_id, id),
  constraint cash_shifts_closed check (
    (closed_at is null) = (closing_counted is null)
    and (closed_at is null) = (closing_expected is null)
    and (closed_at is null) = (closed_by_name is null)
  )
);

create unique index cash_shifts_open_key on cash_shifts(account_id) where closed_at is null;
create index cash_shifts_account_idx on cash_shifts(company_id, account_id, opened_at desc);

-- A closed shift stays as it was; shifts are never deleted (except with the company).
create or replace function cash_shifts_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from companies where id = old.company_id) then
      raise exception using errcode = 'check_violation', message = 'cash_shift_locked';
    end if;
    return old;
  end if;
  if old.closed_at is not null or new.account_id <> old.account_id or new.opened_at <> old.opened_at
     or new.opening_counted <> old.opening_counted or new.opening_expected <> old.opening_expected then
    raise exception using errcode = 'check_violation', message = 'cash_shift_locked';
  end if;
  return new;
end;
$$;

create trigger cash_shifts_guard
  before update or delete on cash_shifts
  for each row execute function cash_shifts_guard();

-- 6. Operations. Numbers go in order per company: 0001, 0002…
create table money_operation_counters (
  company_id uuid primary key references companies(id) on delete cascade,
  last_number integer not null check (last_number > 0)
);

create table money_operations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  number integer not null check (number > 0),
  -- in — приход, out — расход, transfer — between own places (сдали выручку в банк).
  kind text not null check (kind in ('in', 'out', 'transfer')),
  amount numeric(14, 2) not null check (amount > 0),
  op_date date not null,
  -- in/out: where the money came to or left from; transfer: from where.
  account_id uuid not null,
  -- transfer: to where.
  to_account_id uuid,
  method_id uuid,
  category_id uuid,
  -- The point where it happened: the cash desk's point; for card or MKassa — the seller's point.
  warehouse_id uuid,
  -- The cash shift it belongs to (its desk, or the desk of the point for card and MKassa).
  shift_id uuid,
  supplier_id uuid,
  employee_id uuid,
  -- «Кому» when it is not a supplier.
  counterparty text check (counterparty is null or (char_length(counterparty) between 1 and 200 and counterparty = btrim(counterparty))),
  comment text check (comment is null or char_length(comment) between 1 and 500),
  -- The receipt a supplier payment was made for (the debt still closes oldest first).
  document_id uuid,
  -- Set on a reverse operation: it cancels that one.
  reverses_id uuid,
  created_by uuid references users(id) on delete set null,
  created_by_name text not null check (char_length(created_by_name) between 1 and 200),
  created_at timestamptz not null default now(),
  constraint money_operations_company_id_id_key unique (company_id, id),
  constraint money_operations_company_number_key unique (company_id, number),
  constraint money_operations_reverses_key unique (reverses_id),
  constraint money_operations_account_fk foreign key (company_id, account_id) references money_accounts(company_id, id),
  constraint money_operations_to_account_fk foreign key (company_id, to_account_id) references money_accounts(company_id, id),
  constraint money_operations_method_fk foreign key (company_id, method_id) references payment_methods(company_id, id),
  constraint money_operations_category_fk foreign key (company_id, category_id) references money_categories(company_id, id),
  constraint money_operations_warehouse_fk foreign key (company_id, warehouse_id) references warehouses(company_id, id),
  constraint money_operations_shift_fk foreign key (company_id, shift_id) references cash_shifts(company_id, id),
  constraint money_operations_supplier_fk foreign key (company_id, supplier_id) references suppliers(company_id, id),
  constraint money_operations_employee_fk foreign key (company_id, employee_id) references employees(company_id, id),
  constraint money_operations_document_fk foreign key (company_id, document_id) references stock_documents(company_id, id),
  constraint money_operations_reverses_fk foreign key (company_id, reverses_id) references money_operations(company_id, id),
  constraint money_operations_transfer check (
    (kind = 'transfer') = (to_account_id is not null)
    and (kind = 'transfer') = (method_id is null)
    and (kind = 'transfer') = (category_id is null)
  ),
  constraint money_operations_transfer_places check (to_account_id is distinct from account_id)
);

create index money_operations_list_idx on money_operations(company_id, op_date desc, number desc);
create index money_operations_account_idx on money_operations(company_id, account_id);
create index money_operations_to_account_idx on money_operations(company_id, to_account_id) where to_account_id is not null;
create index money_operations_supplier_idx on money_operations(company_id, supplier_id) where supplier_id is not null;
create index money_operations_shift_idx on money_operations(shift_id) where shift_id is not null;
create index money_operations_category_idx on money_operations(company_id, category_id);
create index money_operations_method_idx on money_operations(company_id, method_id);
create index money_operations_document_idx on money_operations(company_id, document_id) where document_id is not null;
create index money_operations_created_idx on money_operations(company_id, created_at desc);

-- The number, and the rules of a new operation: a method leads to the place of the account, a category
-- goes the same way as the operation, a reversal repeats its operation exactly.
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
       or orig.supplier_id is distinct from new.supplier_id then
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
  end if;
  return new;
end;
$$;

create trigger money_operations_before_insert
  before insert on money_operations
  for each row execute function money_operations_before_insert();

-- One place's balance by the given amount; never below zero.
create or replace function money_change(p_account uuid, p_delta numeric)
returns void
language plpgsql
as $$
declare
  current_balance numeric(14, 2);
begin
  select balance into current_balance from money_accounts where id = p_account for update;
  if current_balance + p_delta < 0 then
    perform set_config('money.move', '', true);
    raise exception using errcode = 'check_violation', message = 'money_not_enough', detail = p_account::text;
  end if;
  update money_accounts set balance = balance + p_delta where id = p_account;
end;
$$;

-- An operation moves the money: приход adds, расход takes, перевод does both; a reversal the other way.
create or replace function money_operations_apply()
returns trigger
language plpgsql
as $$
declare
  sign numeric := case when new.reverses_id is null then 1 else -1 end;
begin
  perform set_config('money.move', 'on', true);
  -- Both places of a transfer are locked in one order, so two transfers never wait for each other.
  perform 1 from money_accounts where id in (new.account_id, new.to_account_id) order by id for update;
  if new.kind = 'in' then
    perform money_change(new.account_id, sign * new.amount);
  elsif new.kind = 'out' then
    perform money_change(new.account_id, -sign * new.amount);
  else
    perform money_change(new.account_id, -sign * new.amount);
    perform money_change(new.to_account_id, sign * new.amount);
  end if;
  perform set_config('money.move', '', true);
  return null;
end;
$$;

create trigger money_operations_apply
  after insert on money_operations
  for each row execute function money_operations_apply();

-- Operations are never edited or deleted (except with the whole company).
create or replace function money_operations_protect()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from companies where id = old.company_id) then
    return old;
  end if;
  raise exception using errcode = 'check_violation', message = 'money_operation_locked';
end;
$$;

create trigger money_operations_protect
  before update or delete on money_operations
  for each row execute function money_operations_protect();

-- A method that was used keeps its place: old operations stay where they were.
create or replace function payment_methods_guard()
returns trigger
language plpgsql
as $$
begin
  if new.place <> old.place and exists (select 1 from money_operations where method_id = old.id) then
    raise exception using errcode = 'check_violation', message = 'payment_method_used';
  end if;
  return new;
end;
$$;

create trigger payment_methods_guard
  before update on payment_methods
  for each row execute function payment_methods_guard();

-- 7. What we owe suppliers.
-- Posted receipts and supplier returns with their sums: a receipt — accepted pieces (without defect)
-- at the purchase price; a return — the pieces at the cost they left the point with.
create view supplier_documents as
select
  d.company_id,
  d.supplier_id,
  d.id as document_id,
  d.kind,
  d.number,
  d.doc_date,
  d.posted_at,
  case when d.kind = 'receipt' then (
    select round(coalesce(sum((coalesce(l.quantity, 0) - l.defect) * coalesce(l.price, 0)), 0), 2)
    from stock_document_lines l
    where l.document_id = d.id and l.company_id = d.company_id
  ) else (
    select round(coalesce(sum(-m.quantity * coalesce(m.unit_cost, 0)), 0), 2)
    from stock_movements m
    where m.document_id = d.id and m.company_id = d.company_id and not m.is_reversal
  ) end as amount
from stock_documents d
where d.supplier_id is not null and d.status = 'posted' and d.kind in ('receipt', 'supplier_return');

-- Per supplier: received goods, returned goods, payments, money given back, and the debt
-- (below zero — the supplier owes us).
create view supplier_balances as
select
  s.company_id,
  s.id as supplier_id,
  s.opening_debt,
  coalesce(docs.received, 0) as received,
  coalesce(docs.returned, 0) as returned,
  coalesce(money.paid, 0) as paid,
  coalesce(money.refunded, 0) as refunded,
  s.opening_debt + coalesce(docs.received, 0) - coalesce(docs.returned, 0)
    - coalesce(money.paid, 0) + coalesce(money.refunded, 0) as debt
from suppliers s
left join lateral (
  select sum(sd.amount) filter (where sd.kind = 'receipt') as received,
         sum(sd.amount) filter (where sd.kind = 'supplier_return') as returned
  from supplier_documents sd
  where sd.company_id = s.company_id and sd.supplier_id = s.id
) docs on true
left join lateral (
  select sum(o.amount * case when o.reverses_id is null then 1 else -1 end) filter (where c.system_key = 'supplier_payment') as paid,
         sum(o.amount * case when o.reverses_id is null then 1 else -1 end) filter (where c.system_key = 'supplier_refund') as refunded
  from money_operations o
  join money_categories c on c.id = o.category_id and c.company_id = o.company_id
  where o.company_id = s.company_id and o.supplier_id = s.id and c.system_key in ('supplier_payment', 'supplier_refund')
) money on true;

-- 8. What every company starts with: the two places without a point, methods and categories.
-- Cash desks appear with the first operation or shift at a point.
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

  insert into money_categories (company_id, direction, name, system_key, sort_order)
  values
    (p_company, 'in', 'Выручка магазина', null, 1),
    (p_company, 'in', 'Вложения владельца', null, 2),
    (p_company, 'in', 'Прочий приход', null, 3),
    (p_company, 'in', 'Начальный остаток', 'opening', 90),
    (p_company, 'in', 'Излишек кассы', 'cash_surplus', 91),
    (p_company, 'in', 'Возврат от поставщика', 'supplier_refund', 92),
    (p_company, 'out', 'Оплата поставщику', 'supplier_payment', 0),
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

create or replace function money_companies_after_insert()
returns trigger
language plpgsql
as $$
begin
  perform money_seed_company(new.id);
  return null;
end;
$$;

create trigger companies_money_defaults
  after insert on companies
  for each row execute function money_companies_after_insert();

select money_seed_company(id) from companies;
