-- Services: a product that is sold like goods — at the till and in orders — but has no stock
-- (delivery, installation, repair, gift wrapping).
--
-- A service is a product of kind 'service' with its one variant without options, so everything that
-- sells a variant sells a service too. Its line rides in «Продажа» and «Возврат от покупателя»
-- (revenue, profit and payroll find sales by these documents) and moves nothing: no balance,
-- no movement, no reservation. No other stock document takes a service.

-- 1. The kind, and what only a service has.
alter table products
  add column kind text not null default 'goods',
  -- The cashier types the price at each sale (repair, delivery by distance); `price` is then a hint.
  add column price_at_sale boolean not null default false,
  -- The sale counts in the seller's «процент от своих продаж».
  add column in_sales_percent boolean not null default true,
  add constraint products_kind_check check (kind in ('goods', 'service')),
  add constraint products_price_at_sale_check check (not price_at_sale or kind = 'service'),
  add constraint products_in_sales_percent_check check (in_sales_percent or kind = 'service'),
  -- The last net: anything that would give a service a stock fails here.
  add constraint products_service_stock_check check (kind = 'goods' or stock = 0);

create index products_company_service_idx on products(company_id) where kind = 'service';

-- 2. A product becomes a service only while it is simple and empty: no variants, nothing on hand,
--    nothing held for orders, not in a draft stock document.
create or replace function catalog_products_kind_guard()
returns trigger
language plpgsql
as $$
begin
  if new.kind = 'service' and old.kind <> 'service' then
    if (select count(*) from product_variants where product_id = new.id) > 1
       or exists (select 1 from product_variants where product_id = new.id and options <> '{}'::jsonb) then
      raise exception using errcode = 'check_violation', message = 'service_has_variants';
    end if;
    if exists (
      select 1 from stock_balances b
      join product_variants v on v.id = b.variant_id
      where v.product_id = new.id and (b.quantity <> 0 or b.reserved <> 0)
    ) then
      raise exception using errcode = 'check_violation', message = 'service_has_stock';
    end if;
    if exists (
      select 1 from stock_document_lines l
      join stock_documents d on d.id = l.document_id
      join product_variants v on v.id = l.variant_id
      where v.product_id = new.id and d.status = 'draft' and d.kind not in ('sale', 'customer_return')
    ) then
      raise exception using errcode = 'check_violation', message = 'service_in_draft';
    end if;
  end if;
  return new;
end;
$$;

create trigger products_kind_guard
  before update of kind on products
  for each row execute function catalog_products_kind_guard();

-- A service keeps its one variant without options.
create or replace function catalog_variants_service_guard()
returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from products where id = new.product_id and kind = 'service')
     and (new.options <> '{}'::jsonb
          or exists (select 1 from product_variants where product_id = new.product_id and id <> new.id)) then
    raise exception using errcode = 'check_violation', message = 'service_has_variants';
  end if;
  return new;
end;
$$;

create trigger product_variants_service_guard
  before insert or update of options, product_id on product_variants
  for each row execute function catalog_variants_service_guard();

-- 3. Stock documents: a service is a line only of a sale or of a customer's return.
create or replace function stock_lines_guard()
returns trigger
language plpgsql
as $$
declare
  doc_status text;
  doc_kind text;
begin
  select status, kind into doc_status, doc_kind from stock_documents where id = coalesce(new.document_id, old.document_id);
  if doc_status is not null and doc_status <> 'draft' then
    if tg_op = 'DELETE' and not exists (select 1 from companies where id = old.company_id) then
      return old;
    end if;
    raise exception using errcode = 'check_violation', message = 'stock_document_locked';
  end if;
  if tg_op <> 'DELETE' and doc_kind not in ('sale', 'customer_return') and exists (
    select 1 from product_variants v
    join products p on p.id = v.product_id
    where v.id = new.variant_id and p.kind = 'service'
  ) then
    raise exception using errcode = 'check_violation', message = 'stock_service_line';
  end if;
  return coalesce(new, old);
end;
$$;

-- 4. Moving goods: a service moves nothing and costs nothing (same body as 0013 otherwise).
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
  if exists (
    select 1 from product_variants v
    join products p on p.id = v.product_id
    where v.id = p_variant and p.kind = 'service'
  ) then
    return 0;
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

-- 5. Order lines remember what they were when sold: a card switched later does not rewrite the books.
alter table order_items
  add column is_service boolean not null default false,
  -- false — the line is left out of the seller's percent.
  add column in_percent boolean not null default true,
  add constraint order_items_service_reserved check (not is_service or reserved = 0),
  add constraint order_items_in_percent_check check (in_percent or is_service);
