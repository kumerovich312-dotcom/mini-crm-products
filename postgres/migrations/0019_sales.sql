-- Stage 4: customers, online orders and sales at the till.
--
--   * customers — the CRM card; one system row «Розничный покупатель» per company for sales without a name;
--   * pos_registers, pos_devices — tills at the points and the computer or tablet each one is bound to.
--     A till works without internet: its receipts are numbered on the device (Т1-0015) and arrive later;
--   * orders — one table for both: a sale at a till (channel 'shop', done at once) and an online order
--     a manager keeps (new → confirmed → packed → shipped / handed → done, or cancelled);
--   * order_items — what was sold, as it was sold (name, price, discount) and its cost when it left the point;
--   * order_events — the history of an order and comments;
--   * order_returns — goods brought back: a posted «Возврат от покупателя» and the money given back.
--
-- Goods leave a point only by a posted stock document of the new kind 'sale'; money comes only by money
-- operations with the order (system categories «Выручка магазина» and «Возврат покупателю»).

-- 1. Customers.
create table customers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120 and name = btrim(name)),
  -- +996555123456; one customer per phone in a company.
  phone text check (phone is null or phone ~ '^\+[0-9]{8,15}$'),
  instagram text check (instagram is null or (char_length(instagram) between 1 and 60 and instagram = btrim(instagram))),
  telegram text check (telegram is null or (char_length(telegram) between 1 and 60 and telegram = btrim(telegram))),
  birthday date,
  note text check (note is null or char_length(note) between 1 and 2000),
  vip boolean not null default false,
  -- «Розничный покупатель»: one per company, for sales without a name. Never changed or removed.
  is_retail boolean not null default false,
  -- Where the customer first came from.
  source text check (source is null or source in ('shop', 'whatsapp', 'instagram', 'telegram', 'phone', 'site', 'other')),
  manager_id uuid references users(id) on delete set null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customers_company_id_id_key unique (company_id, id),
  constraint customers_retail_plain check (not is_retail or (phone is null and not vip and manager_id is null))
);

create unique index customers_company_phone_key on customers(company_id, phone) where phone is not null;
create unique index customers_company_retail_key on customers(company_id) where is_retail;
create index customers_company_name_idx on customers(company_id, lower(name));
create index customers_name_trgm_idx on customers using gin (lower(name) gin_trgm_ops);

create trigger customers_set_updated_at
  before update on customers
  for each row execute function set_updated_at();

-- «Розничный покупатель» stays as it is.
create or replace function customers_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if old.is_retail and exists (select 1 from companies where id = old.company_id) then
      raise exception using errcode = 'check_violation', message = 'customer_retail_locked';
    end if;
    return old;
  end if;
  if old.is_retail <> new.is_retail or (old.is_retail and (new.name <> old.name or new.note is distinct from old.note)) then
    raise exception using errcode = 'check_violation', message = 'customer_retail_locked';
  end if;
  return new;
end;
$$;

create trigger customers_guard
  before update or delete on customers
  for each row execute function customers_guard();

create or replace function customers_retail(p_company uuid)
returns uuid
language plpgsql
as $$
declare
  found_id uuid;
begin
  select id into found_id from customers where company_id = p_company and is_retail;
  if found_id is null then
    insert into customers (company_id, name, is_retail, source)
    values (p_company, 'Розничный покупатель', true, 'shop')
    on conflict do nothing;
    select id into found_id from customers where company_id = p_company and is_retail;
  end if;
  return found_id;
end;
$$;

create or replace function customers_companies_after_insert()
returns trigger
language plpgsql
as $$
begin
  perform customers_retail(new.id);
  return null;
end;
$$;

create trigger companies_retail_customer
  after insert on companies
  for each row execute function customers_companies_after_insert();

select customers_retail(id) from companies;

create table customer_addresses (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  customer_id uuid not null,
  address text not null check (char_length(address) between 1 and 300 and address = btrim(address)),
  -- «дом», «работа».
  label text check (label is null or (char_length(label) between 1 and 40 and label = btrim(label))),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  constraint customer_addresses_customer_fk foreign key (company_id, customer_id)
    references customers(company_id, id) on delete cascade
);

create index customer_addresses_customer_idx on customer_addresses(customer_id, sort_order);

-- «Позвонить: пришла новая коллекция» with a date.
create table customer_tasks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  customer_id uuid not null,
  text text not null check (char_length(text) between 1 and 300 and text = btrim(text)),
  due_on date,
  assignee_id uuid references users(id) on delete set null,
  assignee_name text check (assignee_name is null or char_length(assignee_name) between 1 and 200),
  done_at timestamptz,
  done_by_name text check (done_by_name is null or char_length(done_by_name) between 1 and 200),
  created_by uuid references users(id) on delete set null,
  created_by_name text not null check (char_length(created_by_name) between 1 and 200),
  created_at timestamptz not null default now(),
  constraint customer_tasks_customer_fk foreign key (company_id, customer_id)
    references customers(company_id, id) on delete cascade,
  constraint customer_tasks_done check ((done_at is null) = (done_by_name is null))
);

create index customer_tasks_customer_idx on customer_tasks(customer_id, created_at desc);
create index customer_tasks_open_idx on customer_tasks(company_id, due_on) where done_at is null;

-- 2. Tills. A till belongs to a point; its receipts are numbered Т1-0001, Т1-0002…
create table pos_registers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  warehouse_id uuid not null,
  -- Printed before the receipt number.
  code text not null check (code ~ '^[А-ЯЁA-Z][А-ЯЁA-Z0-9]{0,3}$'),
  name text not null check (char_length(name) between 1 and 60 and name = btrim(name)),
  -- The highest receipt number that reached the system; a newly bound device continues after it.
  last_number integer not null default 0 check (last_number >= 0),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pos_registers_company_id_id_key unique (company_id, id),
  constraint pos_registers_warehouse_fk foreign key (company_id, warehouse_id) references warehouses(company_id, id)
);

create unique index pos_registers_company_code_key on pos_registers(company_id, code);
create index pos_registers_warehouse_idx on pos_registers(company_id, warehouse_id);

create trigger pos_registers_set_updated_at
  before update on pos_registers
  for each row execute function set_updated_at();

-- The computer or tablet a till works on. Only the hash of its key is kept; one device per till.
create table pos_devices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  register_id uuid not null,
  token_hash text not null unique,
  -- «Windows · Chrome», as the browser tells.
  label text check (label is null or char_length(label) between 1 and 120),
  bound_by uuid references users(id) on delete set null,
  bound_by_name text not null check (char_length(bound_by_name) between 1 and 200),
  created_at timestamptz not null default now(),
  -- The last time the device was in touch with the system.
  last_seen_at timestamptz,
  revoked_at timestamptz,
  constraint pos_devices_register_fk foreign key (company_id, register_id) references pos_registers(company_id, id)
);

create unique index pos_devices_register_active_key on pos_devices(register_id) where revoked_at is null;

-- 3. Orders and sales.
create table order_counters (
  company_id uuid primary key references companies(id) on delete cascade,
  last_number integer not null check (last_number > 0)
);

create table orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  -- shop — a sale at a till; the rest — where an online order came from.
  channel text not null check (channel in ('shop', 'whatsapp', 'instagram', 'telegram', 'phone', 'site', 'other')),
  -- An online order: № 0231, in order per company. A sale: the receipt number of its till (Т1-0015).
  number integer not null check (number > 0),
  register_id uuid,
  -- Where the goods come from: the till's point, or the point an order is picked at.
  warehouse_id uuid not null,
  customer_id uuid not null,
  status text not null default 'new' check (status in ('new', 'confirmed', 'packed', 'shipped', 'handed', 'done', 'cancelled')),
  -- Goods before the discount on the whole receipt, that discount, delivery; total = goods − discount + delivery.
  items_total numeric(14, 2) not null default 0 check (items_total >= 0),
  discount numeric(14, 2) not null default 0 check (discount >= 0),
  delivery_cost numeric(14, 2) not null default 0 check (delivery_cost >= 0),
  total numeric(14, 2) not null default 0 check (total >= 0),
  -- How what is not paid yet will be paid: at once, when the goods are received, on credit, later.
  pay_term text not null default 'now' check (pay_term in ('now', 'on_delivery', 'debt', 'later')),
  delivery text check (delivery is null or delivery in ('pickup', 'courier', 'service')),
  delivery_address text check (delivery_address is null or (char_length(delivery_address) between 1 and 300 and delivery_address = btrim(delivery_address))),
  delivery_when text check (delivery_when is null or (char_length(delivery_when) between 1 and 100 and delivery_when = btrim(delivery_when))),
  courier text check (courier is null or (char_length(courier) between 1 and 120 and courier = btrim(courier))),
  comment text check (comment is null or char_length(comment) between 1 and 1000),
  -- The manager of an online order; the seller of a sale.
  manager_id uuid references users(id) on delete set null,
  manager_name text check (manager_name is null or char_length(manager_name) between 1 and 200),
  -- A new order holds its goods until this time; a confirmed one — until they leave the point.
  reserve_until timestamptz,
  -- A sale: the device's id of it (sent twice — written once) and when it reached the system.
  device_sale_id uuid,
  synced_at timestamptz,
  -- What was noticed when the sale arrived: sold more than the books had, renumbered, a big discount.
  flags jsonb not null default '[]'::jsonb check (jsonb_typeof(flags) = 'array'),
  confirmed_at timestamptz,
  packed_at timestamptz,
  shipped_at timestamptz,
  handed_at timestamptz,
  done_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text check (cancel_reason is null or char_length(cancel_reason) between 1 and 300),
  created_by uuid references users(id) on delete set null,
  created_by_name text not null check (char_length(created_by_name) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint orders_company_id_id_key unique (company_id, id),
  constraint orders_register_fk foreign key (company_id, register_id) references pos_registers(company_id, id),
  constraint orders_warehouse_fk foreign key (company_id, warehouse_id) references warehouses(company_id, id),
  constraint orders_customer_fk foreign key (company_id, customer_id) references customers(company_id, id),
  constraint orders_shop_till check ((channel = 'shop') = (register_id is not null)),
  constraint orders_shop_device check ((channel = 'shop') = (device_sale_id is not null)),
  constraint orders_shop_done check (channel <> 'shop' or (status = 'done' and delivery is null)),
  constraint orders_total_sum check (total = items_total - discount + delivery_cost),
  constraint orders_discount_max check (discount <= items_total),
  constraint orders_cancelled check ((status = 'cancelled') = (cancelled_at is not null))
);

create unique index orders_company_number_key on orders(company_id, number) where register_id is null;
create unique index orders_register_number_key on orders(register_id, number) where register_id is not null;
create unique index orders_device_sale_key on orders(company_id, device_sale_id) where device_sale_id is not null;
create index orders_company_created_idx on orders(company_id, created_at desc);
create index orders_company_status_idx on orders(company_id, status, created_at desc) where channel <> 'shop';
create index orders_customer_idx on orders(company_id, customer_id, created_at desc);
create index orders_warehouse_idx on orders(company_id, warehouse_id);
create index orders_shop_idx on orders(company_id, register_id, created_at desc) where register_id is not null;

create trigger orders_set_updated_at
  before update on orders
  for each row execute function set_updated_at();

create or replace function orders_before_insert()
returns trigger
language plpgsql
as $$
begin
  if new.number is null and new.register_id is null then
    insert into order_counters (company_id, last_number)
    values (new.company_id, 1)
    on conflict (company_id) do update set last_number = order_counters.last_number + 1
    returning last_number into new.number;
  end if;
  return new;
end;
$$;

create trigger orders_number
  before insert on orders
  for each row execute function orders_before_insert();

-- Orders are never deleted (except with the whole company): cancelled ones stay in the history.
-- A sale keeps its till, number, point, customer and sums.
create or replace function orders_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from companies where id = old.company_id) then
      raise exception using errcode = 'check_violation', message = 'order_locked';
    end if;
    return old;
  end if;
  if new.channel <> old.channel or new.number <> old.number or new.register_id is distinct from old.register_id
     or new.device_sale_id is distinct from old.device_sale_id then
    raise exception using errcode = 'check_violation', message = 'order_locked';
  end if;
  if old.status in ('cancelled', 'done') and new.status <> old.status then
    raise exception using errcode = 'check_violation', message = 'order_locked';
  end if;
  -- Goods and sums change only before the goods leave the point.
  if old.status in ('shipped', 'handed', 'done', 'cancelled')
     and (new.items_total <> old.items_total or new.discount <> old.discount or new.total <> old.total
          or new.warehouse_id <> old.warehouse_id) then
    raise exception using errcode = 'check_violation', message = 'order_locked';
  end if;
  return new;
end;
$$;

create trigger orders_guard
  before update or delete on orders
  for each row execute function orders_guard();

create table order_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  order_id uuid not null,
  variant_id uuid not null,
  -- As sold: the name of the product, the variant («42 · белый»), the article.
  name text not null check (char_length(name) between 1 and 300),
  variant_label text check (variant_label is null or char_length(variant_label) between 1 and 200),
  sku text check (sku is null or char_length(sku) between 1 and 100),
  quantity numeric(14, 3) not null check (quantity > 0),
  price numeric(14, 2) not null check (price >= 0),
  -- The discount on this line, in money.
  discount numeric(14, 2) not null default 0 check (discount >= 0),
  amount numeric(14, 2) not null check (amount >= 0),
  -- Cost of one piece when it left the point; null — not yet left, or unknown.
  unit_cost numeric(14, 2) check (unit_cost >= 0),
  -- Pieces this line holds at the order's point until the goods leave it.
  reserved numeric(14, 3) not null default 0 check (reserved >= 0),
  -- Pieces brought back.
  returned numeric(14, 3) not null default 0 check (returned >= 0),
  sort_order integer not null default 0,
  constraint order_items_company_id_id_key unique (company_id, id),
  constraint order_items_order_fk foreign key (company_id, order_id) references orders(company_id, id) on delete cascade,
  constraint order_items_variant_fk foreign key (company_id, variant_id) references product_variants(company_id, id),
  constraint order_items_amount check (amount = round(quantity * price, 2) - discount),
  constraint order_items_reserved_max check (reserved <= quantity),
  constraint order_items_returned_max check (returned <= quantity)
);

create index order_items_order_idx on order_items(order_id, sort_order);
create index order_items_variant_idx on order_items(company_id, variant_id);

create table order_events (
  id bigint generated always as identity primary key,
  company_id uuid not null,
  order_id uuid not null,
  kind text not null check (kind in ('created', 'status', 'comment', 'payment', 'edit', 'return', 'cancel')),
  text text not null check (char_length(text) between 1 and 1000),
  author_id uuid references users(id) on delete set null,
  author_name text not null check (char_length(author_name) between 1 and 200),
  created_at timestamptz not null default now(),
  constraint order_events_order_fk foreign key (company_id, order_id) references orders(company_id, id) on delete cascade
);

create index order_events_order_idx on order_events(order_id, id);

-- 4. Stock: the new document kind «Продажа» and its link to the order.
alter table stock_documents drop constraint stock_documents_kind_check;
alter table stock_documents add constraint stock_documents_kind_check
  check (kind in ('receipt', 'posting', 'writeoff', 'transfer', 'count', 'customer_return', 'supplier_return', 'sale'));
-- pos — written by a till; order — by an online order.
alter table stock_documents drop constraint stock_documents_source_check;
alter table stock_documents add constraint stock_documents_source_check
  check (source in ('manual', 'card', 'import', 'start', 'auto', 'pos', 'order'));
alter table stock_documents add column order_id uuid;
alter table stock_documents add constraint stock_documents_order_fk
  foreign key (company_id, order_id) references orders(company_id, id);
alter table stock_documents add constraint stock_documents_order_kind
  check (order_id is null or kind in ('sale', 'customer_return', 'posting'));
alter table stock_documents add constraint stock_documents_sale_order
  check (kind <> 'sale' or order_id is not null);
create index stock_documents_order_idx on stock_documents(company_id, order_id) where order_id is not null;

create table order_returns (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  order_id uuid not null,
  warehouse_id uuid not null,
  register_id uuid,
  -- What the returned goods cost in the order; how much of it was given back in money
  -- (the rest lowers what the customer owes).
  amount numeric(14, 2) not null check (amount >= 0),
  refunded numeric(14, 2) not null default 0 check (refunded >= 0 and refunded <= amount),
  reason text check (reason is null or (char_length(reason) between 1 and 300 and reason = btrim(reason))),
  -- From a till: the device's id of the return (sent twice — written once).
  device_return_id uuid,
  stock_document_id uuid not null,
  created_by uuid references users(id) on delete set null,
  created_by_name text not null check (char_length(created_by_name) between 1 and 200),
  created_at timestamptz not null default now(),
  constraint order_returns_company_id_id_key unique (company_id, id),
  constraint order_returns_order_fk foreign key (company_id, order_id) references orders(company_id, id),
  constraint order_returns_warehouse_fk foreign key (company_id, warehouse_id) references warehouses(company_id, id),
  constraint order_returns_register_fk foreign key (company_id, register_id) references pos_registers(company_id, id),
  constraint order_returns_document_fk foreign key (company_id, stock_document_id) references stock_documents(company_id, id)
);

create unique index order_returns_device_key on order_returns(company_id, device_return_id) where device_return_id is not null;
create index order_returns_order_idx on order_returns(company_id, order_id);

create table order_return_items (
  return_id uuid not null,
  company_id uuid not null,
  order_item_id uuid not null,
  quantity numeric(14, 3) not null check (quantity > 0),
  amount numeric(14, 2) not null check (amount >= 0),
  primary key (return_id, order_item_id),
  constraint order_return_items_return_fk foreign key (company_id, return_id) references order_returns(company_id, id) on delete cascade,
  constraint order_return_items_item_fk foreign key (company_id, order_item_id) references order_items(company_id, id)
);

-- Posting knows the new kind: a sale takes the goods from the point.
create or replace function stock_post_document(p_company uuid, p_document uuid, p_user uuid, p_user_name text)
returns void
language plpgsql
as $$
declare
  doc stock_documents%rowtype;
  line record;
  current_qty numeric(14, 3);
  cost numeric(14, 2);
begin
  select * into doc from stock_documents where id = p_document and company_id = p_company for update;
  if not found then
    raise exception using errcode = 'no_data_found', message = 'stock_document_not_found';
  end if;
  if doc.status <> 'draft' then
    raise exception using errcode = 'check_violation', message = 'stock_document_not_draft';
  end if;
  if exists (
    select 1 from warehouses
    where company_id = p_company and id in (doc.warehouse_id, doc.to_warehouse_id) and archived_at is not null
  ) and doc.kind not in ('sale', 'customer_return') then
    raise exception using errcode = 'check_violation', message = 'warehouse_archived';
  end if;
  if doc.kind = 'writeoff' and doc.reason is null then
    raise exception using errcode = 'check_violation', message = 'stock_writeoff_reason';
  end if;
  if not exists (
    select 1 from stock_document_lines
    where document_id = doc.id and (quantity > 0 or (doc.kind = 'count' and quantity is not null))
  ) then
    raise exception using errcode = 'check_violation', message = 'stock_document_empty';
  end if;

  -- Variants in one order, so two documents posted at once lock balance rows in the same order.
  for line in
    select * from stock_document_lines where document_id = doc.id order by variant_id
  loop
    case doc.kind
      when 'receipt' then
        perform stock_move(p_company, doc.id, doc.warehouse_id, line.variant_id,
          coalesce(line.quantity, 0) - line.defect, line.price, false);
      when 'posting' then
        perform stock_move(p_company, doc.id, doc.warehouse_id, line.variant_id, coalesce(line.quantity, 0), line.price, false);
      when 'customer_return' then
        perform stock_move(p_company, doc.id, doc.warehouse_id, line.variant_id, coalesce(line.quantity, 0), line.price, false);
      when 'writeoff', 'supplier_return', 'sale' then
        perform stock_move(p_company, doc.id, doc.warehouse_id, line.variant_id, -coalesce(line.quantity, 0), null, false);
      when 'transfer' then
        if coalesce(line.quantity, 0) > 0 then
          cost := stock_move(p_company, doc.id, doc.warehouse_id, line.variant_id, -line.quantity, null, false);
          perform stock_move(p_company, doc.id, doc.to_warehouse_id, line.variant_id, line.quantity, cost, false);
        end if;
      when 'count' then
        -- Sales during the count are already in the balance: the point ends with what was counted.
        if line.quantity is not null then
          select coalesce((
            select quantity from stock_balances
            where warehouse_id = doc.warehouse_id and variant_id = line.variant_id
            for update
          ), 0) into current_qty;
          perform stock_move(p_company, doc.id, doc.warehouse_id, line.variant_id, line.quantity - current_qty, null, false);
        end if;
    end case;
  end loop;

  update stock_documents
  set status = 'posted', posted_by = p_user, posted_by_name = p_user_name, posted_at = now()
  where id = doc.id;
end;
$$;

-- Reserved goods: an online order holds them at its point. Changes only `reserved` (not the stock).
-- Returns how many pieces were actually reserved or released.
create or replace function stock_reserve(p_company uuid, p_warehouse uuid, p_variant uuid, p_qty numeric)
returns numeric
language plpgsql
as $$
declare
  bal stock_balances%rowtype;
  changed numeric(14, 3);
begin
  if p_qty = 0 then
    return 0;
  end if;
  select * into bal from stock_balances
  where company_id = p_company and warehouse_id = p_warehouse and variant_id = p_variant
  for update;
  if not found then
    return 0;
  end if;
  if p_qty > 0 then
    changed := least(p_qty, greatest(bal.quantity - bal.reserved, 0));
  else
    changed := -least(-p_qty, bal.reserved);
  end if;
  if changed <> 0 then
    update stock_balances set reserved = reserved + changed, updated_at = now()
    where warehouse_id = p_warehouse and variant_id = p_variant;
  end if;
  return changed;
end;
$$;

-- 5. Money: payments and refunds point to the order.
alter table money_operations add column order_id uuid;
alter table money_operations add constraint money_operations_order_fk
  foreign key (company_id, order_id) references orders(company_id, id);
create index money_operations_order_idx on money_operations(company_id, order_id) where order_id is not null;

alter table order_returns add column operation_id uuid;
alter table order_returns add constraint order_returns_operation_fk
  foreign key (company_id, operation_id) references money_operations(company_id, id);

alter table money_categories drop constraint money_categories_system_key;
alter table money_categories add constraint money_categories_system_key check (
  system_key is null
  or (system_key in ('opening', 'cash_surplus', 'supplier_refund', 'sale') and direction = 'in')
  or (system_key in ('supplier_payment', 'cash_shortage', 'salary', 'sale_refund') and direction = 'out')
);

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
       or orig.employee_id is distinct from new.employee_id
       or orig.order_id is distinct from new.order_id then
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
    if cat.system_key = 'sale_refund' and new.order_id is null then
      raise exception using errcode = 'check_violation', message = 'money_order_required';
    end if;
    if new.order_id is not null and cat.system_key is distinct from 'sale' and cat.system_key is distinct from 'sale_refund' then
      raise exception using errcode = 'check_violation', message = 'money_order_category';
    end if;
  end if;
  return new;
end;
$$;

-- The company's «Выручка магазина» becomes the system category of sales (old operations keep it);
-- «Возврат покупателю» — of refunds.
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

  update money_categories
  set system_key = 'salary', hidden_at = null
  where company_id = p_company and direction = 'out' and lower(name) = 'зарплата' and system_key is null
    and not exists (select 1 from money_categories c where c.company_id = p_company and c.system_key = 'salary');

  update money_categories
  set system_key = 'sale', hidden_at = null
  where id = (
    select id from money_categories
    where company_id = p_company and direction = 'in' and lower(name) = 'выручка магазина' and system_key is null
    order by created_at limit 1
  )
    and not exists (select 1 from money_categories c where c.company_id = p_company and c.system_key = 'sale');

  update money_categories
  set system_key = 'sale_refund', hidden_at = null
  where id = (
    select id from money_categories
    where company_id = p_company and direction = 'out' and lower(name) = 'возврат покупателю' and system_key is null
    order by created_at limit 1
  )
    and not exists (select 1 from money_categories c where c.company_id = p_company and c.system_key = 'sale_refund');

  insert into money_categories (company_id, direction, name, system_key, sort_order)
  values
    (p_company, 'in', 'Выручка магазина', 'sale', 1),
    (p_company, 'in', 'Вложения владельца', null, 2),
    (p_company, 'in', 'Прочий приход', null, 3),
    (p_company, 'in', 'Начальный остаток', 'opening', 90),
    (p_company, 'in', 'Излишек кассы', 'cash_surplus', 91),
    (p_company, 'in', 'Возврат от поставщика', 'supplier_refund', 92),
    (p_company, 'out', 'Оплата поставщику', 'supplier_payment', 0),
    (p_company, 'out', 'Зарплата', 'salary', 0),
    (p_company, 'out', 'Возврат покупателю', 'sale_refund', 0),
    (p_company, 'out', 'Аренда', null, 1),
    (p_company, 'out', 'Доставка и такси', null, 2),
    (p_company, 'out', 'Реклама', null, 3),
    (p_company, 'out', 'Хозрасходы', null, 4),
    (p_company, 'out', 'Налоги и сборы', null, 5),
    (p_company, 'out', 'Изъятие владельца', null, 6),
    (p_company, 'out', 'Прочий расход', null, 7),
    (p_company, 'out', 'Недостача кассы', 'cash_shortage', 91)
  on conflict do nothing;

  -- A company had renamed or removed «Выручка магазина»: the sales category gets a name of its own.
  insert into money_categories (company_id, direction, name, system_key, sort_order)
  select p_company, 'in', 'Продажи', 'sale', 1
  where not exists (select 1 from money_categories c where c.company_id = p_company and c.system_key = 'sale')
  on conflict do nothing;
  insert into money_categories (company_id, direction, name, system_key, sort_order)
  select p_company, 'out', 'Возвраты покупателям', 'sale_refund', 0
  where not exists (select 1 from money_categories c where c.company_id = p_company and c.system_key = 'sale_refund')
  on conflict do nothing;
end;
$$;

select money_seed_company(id) from companies;
