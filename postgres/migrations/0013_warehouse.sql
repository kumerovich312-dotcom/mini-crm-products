-- Stage 3: warehouses and points, stock documents, movements and balances; two new roles and
-- rights that a company can change for itself.
--
-- Stock changes only through a posted document:
--   * posting a document writes movements and updates stock_balances in the same transaction,
--     with the balance row locked (stock_post_document → stock_move);
--   * movements are never edited or deleted; cancelling writes reverse movements;
--   * product_variants.stock (and through it products.stock) is the total of the balances and is
--     kept by the database; a direct write is refused, except the old paths that set a product's
--     total (Telegram bot, API): those become a posted document on the main point.

-- 1. Roles: seller (works at a shop) and HR (employees and payroll).
alter table profiles drop constraint if exists profiles_role_check;
alter table profiles
  add constraint profiles_role_check
  check (role in ('owner', 'admin', 'manager', 'seller', 'storekeeper', 'cashier', 'accountant', 'hr'));

-- 2. Rights. The defaults live in src/server/permissions.ts; a row here changes one tick for one
-- role in one company. The owner always has every right, so there are no rows for 'owner'.
create table role_permission_overrides (
  company_id uuid not null references companies(id) on delete cascade,
  role text not null check (role in ('admin', 'manager', 'seller', 'storekeeper', 'cashier', 'accountant', 'hr')),
  permission text not null check (permission ~ '^[a-z_]+\.[a-z_]+$'),
  allowed boolean not null,
  updated_at timestamptz not null default now(),
  primary key (company_id, role, permission)
);

-- 3. Warehouses and points: shops, warehouses, pickup points. Any number per company.
create table warehouses (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100 and name = btrim(name)),
  kind text not null default 'warehouse' check (kind in ('shop', 'warehouse', 'pickup')),
  address text check (address is null or (char_length(address) between 1 and 300 and address = btrim(address))),
  phone text check (phone is null or (char_length(phone) between 1 and 40 and phone = btrim(phone))),
  -- Sales on the spot and orders picked up here take goods from this point.
  sells_here boolean not null default false,
  -- The bot may say "есть в магазине на …" with this point's address.
  bot_mentions boolean not null default false,
  -- Put into new documents and sales by default. Exactly one per company.
  is_main boolean not null default false,
  -- Order of the points; the same order as the columns in «Остатки».
  sort_order integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint warehouses_company_id_id_key unique (company_id, id),
  constraint warehouses_main_not_archived check (not (is_main and archived_at is not null))
);

create unique index warehouses_company_name_key on warehouses(company_id, lower(name));
create unique index warehouses_company_main_key on warehouses(company_id) where is_main;
create index warehouses_company_sort_idx on warehouses(company_id, sort_order, created_at);

create trigger warehouses_set_updated_at
  before update on warehouses
  for each row execute function set_updated_at();

-- The company's main point; created when a company has none yet.
create or replace function stock_main_warehouse(p_company uuid)
returns uuid
language plpgsql
as $$
declare
  found_id uuid;
begin
  select id into found_id from warehouses where company_id = p_company and is_main;
  if found_id is null then
    insert into warehouses (company_id, name, kind, sells_here, is_main)
    values (p_company, 'Основной склад', 'warehouse', true, true)
    on conflict do nothing;
    select id into found_id from warehouses where company_id = p_company and is_main;
  end if;
  return found_id;
end;
$$;

create or replace function stock_companies_after_insert()
returns trigger
language plpgsql
as $$
begin
  perform stock_main_warehouse(new.id);
  return null;
end;
$$;

create trigger companies_main_warehouse
  after insert on companies
  for each row execute function stock_companies_after_insert();

-- 4. Documents. Numbers go in order per company and type: ПР-0001, ИН-0001…
create table stock_document_counters (
  company_id uuid not null references companies(id) on delete cascade,
  kind text not null,
  last_number integer not null check (last_number > 0),
  primary key (company_id, kind)
);

create table stock_documents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  -- receipt — приёмка от поставщика; posting — оприходование; writeoff — списание;
  -- transfer — перемещение; count — инвентаризация (и корректировка из карточки);
  -- customer_return — возврат от покупателя; supplier_return — возврат поставщику.
  kind text not null check (kind in ('receipt', 'posting', 'writeoff', 'transfer', 'count', 'customer_return', 'supplier_return')),
  number integer not null check (number > 0),
  status text not null default 'draft' check (status in ('draft', 'posted', 'cancelled')),
  doc_date date not null default current_date,
  warehouse_id uuid not null,
  -- Transfer only: where the goods go.
  to_warehouse_id uuid,
  supplier text check (supplier is null or (char_length(supplier) between 1 and 200 and supplier = btrim(supplier))),
  supplier_doc text check (supplier_doc is null or (char_length(supplier_doc) between 1 and 100 and supplier_doc = btrim(supplier_doc))),
  -- Write-off: why (брак, порча, потеря, на нужды магазина…).
  reason text check (reason is null or (char_length(reason) between 1 and 200 and reason = btrim(reason))),
  comment text check (comment is null or char_length(comment) between 1 and 1000),
  -- manual — made in «Документы»; card — «Поправить остаток» in the product card; import — a file;
  -- start — stock moved in when warehouses appeared; auto — a total set outside documents (bot, API).
  source text not null default 'manual' check (source in ('manual', 'card', 'import', 'start', 'auto')),
  -- Count: book quantities are taken at this moment.
  count_started_at timestamptz,
  created_by uuid references users(id) on delete set null,
  created_by_name text not null check (char_length(created_by_name) between 1 and 200),
  posted_by uuid references users(id) on delete set null,
  posted_by_name text,
  posted_at timestamptz,
  cancelled_by uuid references users(id) on delete set null,
  cancelled_by_name text,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stock_documents_company_id_id_key unique (company_id, id),
  constraint stock_documents_company_number_key unique (company_id, kind, number),
  constraint stock_documents_warehouse_fk foreign key (company_id, warehouse_id)
    references warehouses(company_id, id),
  constraint stock_documents_to_warehouse_fk foreign key (company_id, to_warehouse_id)
    references warehouses(company_id, id),
  constraint stock_documents_transfer_target check ((kind = 'transfer') = (to_warehouse_id is not null)),
  constraint stock_documents_transfer_points check (to_warehouse_id is distinct from warehouse_id),
  constraint stock_documents_writeoff_reason check (kind <> 'writeoff' or status = 'draft' or reason is not null),
  constraint stock_documents_posted check ((status = 'draft') = (posted_at is null)),
  constraint stock_documents_cancelled check ((status = 'cancelled') = (cancelled_at is not null))
);

create index stock_documents_company_list_idx on stock_documents(company_id, doc_date desc, created_at desc);
create index stock_documents_company_status_idx on stock_documents(company_id, status);
create index stock_documents_warehouse_idx on stock_documents(company_id, warehouse_id);
create index stock_documents_to_warehouse_idx on stock_documents(company_id, to_warehouse_id) where to_warehouse_id is not null;

create trigger stock_documents_set_updated_at
  before update on stock_documents
  for each row execute function set_updated_at();

create or replace function stock_next_number(p_company uuid, p_kind text)
returns integer
language sql
as $$
  insert into stock_document_counters (company_id, kind, last_number)
  values (p_company, p_kind, 1)
  on conflict (company_id, kind) do update set last_number = stock_document_counters.last_number + 1
  returning last_number;
$$;

create or replace function stock_documents_before_insert()
returns trigger
language plpgsql
as $$
begin
  if new.number is null then
    new.number := stock_next_number(new.company_id, new.kind);
  end if;
  return new;
end;
$$;

create trigger stock_documents_number
  before insert on stock_documents
  for each row execute function stock_documents_before_insert();

-- A posted document changes only by being cancelled; posted and cancelled ones are never deleted
-- (except together with the whole company).
create or replace function stock_documents_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' and exists (select 1 from companies where id = old.company_id) then
      raise exception using errcode = 'check_violation', message = 'stock_document_locked';
    end if;
    return old;
  end if;
  if old.status <> 'draft' and not (
    old.status = 'posted' and new.status = 'cancelled'
    and new.kind = old.kind and new.number = old.number and new.doc_date = old.doc_date
    and new.warehouse_id = old.warehouse_id and new.to_warehouse_id is not distinct from old.to_warehouse_id
  ) then
    raise exception using errcode = 'check_violation', message = 'stock_document_locked';
  end if;
  return new;
end;
$$;

create trigger stock_documents_guard
  before update or delete on stock_documents
  for each row execute function stock_documents_guard();

-- Lines: one per variant. The meaning of the numbers depends on the type:
--   receipt — expected: по накладной, quantity: принято, defect: из них брак, price: закупочная;
--   posting — quantity, price; writeoff, transfer, returns — quantity;
--   count — expected: учёт на начало подсчёта, quantity: факт (null — ещё не посчитано).
create table stock_document_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  document_id uuid not null,
  variant_id uuid not null,
  expected numeric(14, 3) check (expected >= 0),
  quantity numeric(14, 3) check (quantity >= 0),
  defect numeric(14, 3) not null default 0 check (defect >= 0),
  price numeric(14, 2) check (price >= 0),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  constraint stock_document_lines_document_fk foreign key (company_id, document_id)
    references stock_documents(company_id, id) on delete cascade,
  constraint stock_document_lines_variant_fk foreign key (company_id, variant_id)
    references product_variants(company_id, id),
  constraint stock_document_lines_variant_key unique (document_id, variant_id),
  constraint stock_document_lines_defect check (quantity is null or defect <= quantity)
);

create index stock_document_lines_document_idx on stock_document_lines(document_id, sort_order);
create index stock_document_lines_variant_idx on stock_document_lines(company_id, variant_id);

-- Lines change only while the document is a draft.
create or replace function stock_lines_guard()
returns trigger
language plpgsql
as $$
declare
  doc_status text;
begin
  select status into doc_status from stock_documents where id = coalesce(new.document_id, old.document_id);
  if doc_status is not null and doc_status <> 'draft' then
    if tg_op = 'DELETE' and not exists (select 1 from companies where id = old.company_id) then
      return old;
    end if;
    raise exception using errcode = 'check_violation', message = 'stock_document_locked';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger stock_document_lines_guard
  before insert or update or delete on stock_document_lines
  for each row execute function stock_lines_guard();

-- 5. Movements: what a posted document did to a point's stock. Append-only.
create table stock_movements (
  id bigint generated always as identity primary key,
  company_id uuid not null references companies(id) on delete cascade,
  document_id uuid not null,
  warehouse_id uuid not null,
  variant_id uuid not null,
  -- Plus — came in, minus — went out.
  quantity numeric(14, 3) not null check (quantity <> 0),
  -- Cost of one piece at that moment; null — unknown (stock entered without a price).
  unit_cost numeric(14, 2) check (unit_cost >= 0),
  -- A movement written by cancelling the document.
  is_reversal boolean not null default false,
  created_at timestamptz not null default now(),
  constraint stock_movements_document_fk foreign key (company_id, document_id)
    references stock_documents(company_id, id),
  constraint stock_movements_warehouse_fk foreign key (company_id, warehouse_id)
    references warehouses(company_id, id),
  constraint stock_movements_variant_fk foreign key (company_id, variant_id)
    references product_variants(company_id, id)
);

create index stock_movements_document_idx on stock_movements(document_id);
create index stock_movements_variant_idx on stock_movements(company_id, variant_id, warehouse_id, id);
create index stock_movements_warehouse_idx on stock_movements(company_id, warehouse_id, id);

create or replace function stock_movements_protect()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from companies where id = old.company_id) then
    return old;
  end if;
  raise exception 'stock_movements is append-only';
end;
$$;

create trigger stock_movements_protect
  before update or delete on stock_movements
  for each row execute function stock_movements_protect();

-- 6. Balances per point and variant: on hand, reserved by orders (stage 4), average cost.
create table stock_balances (
  company_id uuid not null references companies(id) on delete cascade,
  warehouse_id uuid not null,
  variant_id uuid not null,
  quantity numeric(14, 3) not null default 0 check (quantity >= 0),
  reserved numeric(14, 3) not null default 0 check (reserved >= 0),
  -- Average cost of one piece at this point; null — unknown.
  avg_cost numeric(14, 2) check (avg_cost >= 0),
  updated_at timestamptz not null default now(),
  primary key (warehouse_id, variant_id),
  constraint stock_balances_warehouse_fk foreign key (company_id, warehouse_id)
    references warehouses(company_id, id),
  constraint stock_balances_variant_fk foreign key (company_id, variant_id)
    references product_variants(company_id, id) on delete cascade
);

create index stock_balances_variant_idx on stock_balances(company_id, variant_id);

-- Balances change only inside stock_move().
create or replace function stock_balances_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('stock.move', true), '') <> 'on' then
    raise exception using errcode = 'check_violation', message = 'stock_via_documents';
  end if;
  return new;
end;
$$;

create trigger stock_balances_guard
  before insert or update of quantity, avg_cost on stock_balances
  for each row execute function stock_balances_guard();

-- product_variants.stock = total of the variant's balances (and products.stock = total of the
-- variants, see 0005).
create or replace function stock_balances_after_change()
returns trigger
language plpgsql
as $$
declare
  target uuid := coalesce(new.variant_id, old.variant_id);
  total numeric(14, 3);
begin
  select coalesce(sum(quantity), 0) into total from stock_balances where variant_id = target;
  perform set_config('stock.sync', 'on', true);
  update product_variants set stock = total where id = target and stock is distinct from total;
  perform set_config('stock.sync', '', true);
  return null;
end;
$$;

create trigger stock_balances_sync_variant
  after insert or delete or update of quantity on stock_balances
  for each row execute function stock_balances_after_change();

-- A variant's stock is written only by the trigger above.
create or replace function stock_variants_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('stock.sync', true), '') = 'on' then
    return new;
  end if;
  if (tg_op = 'INSERT' and new.stock <> 0) or (tg_op = 'UPDATE' and new.stock is distinct from old.stock) then
    raise exception using errcode = 'check_violation', message = 'stock_via_documents';
  end if;
  return new;
end;
$$;

-- 7. Moving goods. One call — one movement: locks the balance row, checks there is enough,
-- updates the quantity and the average cost, writes the movement. Returns the cost of one piece.
--   qty > 0 — in, at p_cost (null — at the current average);
--   qty < 0 — out, at the current average; when cancelling an incoming movement (p_reversal and
--   p_cost given) the average is recalculated without those pieces.
create or replace function stock_move(
  p_company uuid,
  p_document uuid,
  p_warehouse uuid,
  p_variant uuid,
  p_qty numeric,
  p_cost numeric,
  p_reversal boolean
)
returns numeric
language plpgsql
as $$
declare
  bal stock_balances%rowtype;
  used numeric(14, 2);
  new_avg numeric(14, 2);
  left_qty numeric(14, 3);
begin
  if p_qty = 0 then
    return null;
  end if;

  perform set_config('stock.move', 'on', true);
  insert into stock_balances (company_id, warehouse_id, variant_id)
  values (p_company, p_warehouse, p_variant)
  on conflict do nothing;
  select * into bal from stock_balances where warehouse_id = p_warehouse and variant_id = p_variant for update;

  if p_qty > 0 then
    used := coalesce(p_cost, bal.avg_cost);
    new_avg := case
      when bal.avg_cost is null or bal.quantity <= 0 then used
      when used is null then bal.avg_cost
      else round((bal.quantity * bal.avg_cost + p_qty * used) / (bal.quantity + p_qty), 2)
    end;
  else
    left_qty := bal.quantity + p_qty;
    if left_qty < 0 then
      perform set_config('stock.move', '', true);
      raise exception using
        errcode = 'check_violation',
        message = 'stock_not_enough',
        detail = p_variant::text || ' ' || p_warehouse::text;
    end if;
    if p_reversal and p_cost is not null then
      used := p_cost;
      new_avg := case
        when left_qty <= 0 or bal.avg_cost is null then bal.avg_cost
        else greatest(round((bal.quantity * bal.avg_cost + p_qty * p_cost) / left_qty, 2), 0)
      end;
    else
      used := bal.avg_cost;
      new_avg := bal.avg_cost;
    end if;
  end if;

  update stock_balances
  set quantity = quantity + p_qty, avg_cost = new_avg, updated_at = now()
  where warehouse_id = p_warehouse and variant_id = p_variant;
  perform set_config('stock.move', '', true);

  insert into stock_movements (company_id, document_id, warehouse_id, variant_id, quantity, unit_cost, is_reversal)
  values (p_company, p_document, p_warehouse, p_variant, p_qty, used, p_reversal);
  return used;
end;
$$;

-- Posting: the draft's lines become movements, the document becomes «проведён».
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
  ) then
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
        perform stock_move(p_company, doc.id, doc.warehouse_id, line.variant_id, coalesce(line.quantity, 0), null, false);
      when 'writeoff', 'supplier_return' then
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

-- Cancelling: every movement of the document is reversed; the history stays.
create or replace function stock_cancel_document(p_company uuid, p_document uuid, p_user uuid, p_user_name text)
returns void
language plpgsql
as $$
declare
  doc stock_documents%rowtype;
  m record;
begin
  select * into doc from stock_documents where id = p_document and company_id = p_company for update;
  if not found then
    raise exception using errcode = 'no_data_found', message = 'stock_document_not_found';
  end if;
  if doc.status <> 'posted' then
    raise exception using errcode = 'check_violation', message = 'stock_document_not_posted';
  end if;

  -- Outgoing reversals (goods coming back) first, so a transfer is undone without a shortage.
  for m in
    select * from stock_movements
    where document_id = doc.id and not is_reversal
    order by (quantity > 0), variant_id, warehouse_id, id
  loop
    perform stock_move(p_company, doc.id, m.warehouse_id, m.variant_id, -m.quantity, m.unit_cost, true);
  end loop;

  update stock_documents
  set status = 'cancelled', cancelled_by = p_user, cancelled_by_name = p_user_name, cancelled_at = now()
  where id = doc.id;
end;
$$;

-- A product's total set outside documents (Telegram bot, API, old code): the difference goes to the
-- main point as a posted document — «Оприходование» for a new product, «Инвентаризация» otherwise.
create or replace function stock_set_total(p_company uuid, p_variant uuid, p_total numeric, p_source text)
returns uuid
language plpgsql
as $$
declare
  main uuid;
  total numeric(14, 3);
  main_qty numeric(14, 3);
  doc uuid;
begin
  if p_total is null or p_total < 0 then
    raise exception using errcode = 'check_violation', message = 'stock_not_enough';
  end if;
  main := stock_main_warehouse(p_company);
  select coalesce(sum(quantity), 0) into total from stock_balances where variant_id = p_variant;
  if total = p_total then
    return null;
  end if;
  select coalesce((select quantity from stock_balances where warehouse_id = main and variant_id = p_variant), 0)
  into main_qty;
  if main_qty + (p_total - total) < 0 then
    raise exception using errcode = 'check_violation', message = 'stock_not_enough',
      detail = p_variant::text || ' ' || main::text;
  end if;

  if total = 0 then
    insert into stock_documents (company_id, kind, warehouse_id, source, comment, created_by_name)
    values (p_company, 'posting', main, p_source, 'Остаток указан вне складских документов', 'Система')
    returning id into doc;
    insert into stock_document_lines (company_id, document_id, variant_id, quantity)
    values (p_company, doc, p_variant, p_total);
  else
    insert into stock_documents (company_id, kind, warehouse_id, source, comment, created_by_name, count_started_at)
    values (p_company, 'count', main, p_source, 'Остаток изменён вне складских документов', 'Система', now())
    returning id into doc;
    insert into stock_document_lines (company_id, document_id, variant_id, expected, quantity)
    values (p_company, doc, p_variant, main_qty, main_qty + (p_total - total));
  end if;
  perform stock_post_document(p_company, doc, null, 'Система');
  return doc;
end;
$$;

-- 8. Old paths that write a product's total (0005): a new product's stock and products.stock of a
-- simple product now go through stock_set_total().
create or replace function catalog_products_after_insert()
returns trigger
language plpgsql
as $$
declare
  variant uuid;
begin
  insert into product_variants (company_id, product_id, sku, options, stock)
  values (new.company_id, new.id, new.sku, '{}'::jsonb, 0)
  returning id into variant;
  if new.stock > 0 then
    perform stock_set_total(new.company_id, variant, new.stock, 'auto');
  end if;
  return null;
end;
$$;

create or replace function catalog_products_after_update()
returns trigger
language plpgsql
as $$
declare
  total numeric(14, 3);
  variant uuid;
begin
  if new.stock is distinct from old.stock then
    select coalesce(sum(stock), 0) into total from product_variants where product_id = new.id;
    -- Equal when the change came from a variant (catalog_sync_product_stock).
    if total is distinct from new.stock then
      if exists (select 1 from product_variants where product_id = new.id and options <> '{}'::jsonb) then
        raise exception using
          errcode = 'check_violation',
          message = 'product_has_variants',
          detail = 'Stock of a product with options is changed per variant.';
      end if;
      select id into variant from product_variants where product_id = new.id and options = '{}'::jsonb;
      if variant is not null then
        perform stock_set_total(new.company_id, variant, new.stock, 'auto');
      end if;
    end if;
  end if;

  if new.sku is distinct from old.sku then
    update product_variants
    set sku = new.sku
    where product_id = new.id and options = '{}'::jsonb and sku is distinct from new.sku;
  end if;
  return null;
end;
$$;

-- 9. Every company gets its main point; the stock it has today moves there as one posted
-- «Оприходование» (cost unknown). Then direct writes to variant stock are switched off.
insert into warehouses (company_id, name, kind, sells_here, is_main)
select c.id, 'Основной склад', 'warehouse', true, true
from companies c
where not exists (select 1 from warehouses w where w.company_id = c.id and w.is_main);

do $$
declare
  company record;
  doc uuid;
begin
  for company in
    select distinct v.company_id from product_variants v where v.stock > 0
  loop
    insert into stock_documents (company_id, kind, warehouse_id, source, comment, created_by_name)
    values (company.company_id, 'posting', stock_main_warehouse(company.company_id), 'start',
            'Начальные остатки: перенос при переходе на складской учёт', 'Система')
    returning id into doc;
    insert into stock_document_lines (company_id, document_id, variant_id, quantity, sort_order)
    select v.company_id, doc, v.id, v.stock, row_number() over (order by p.created_at, v.sort_order, v.id)
    from product_variants v
    join products p on p.id = v.product_id
    where v.company_id = company.company_id and v.stock > 0;
    perform stock_post_document(company.company_id, doc, null, 'Система');
  end loop;
end;
$$;

create trigger product_variants_stock_guard
  before insert or update of stock on product_variants
  for each row execute function stock_variants_guard();
