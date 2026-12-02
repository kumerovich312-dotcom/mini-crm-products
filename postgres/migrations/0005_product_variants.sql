-- Product variants: sizes, colours and other options, each with its own SKU, price and stock.
--
-- Every product has at least one variant. A simple product has exactly one, without options
-- ('{}'), and the screens hide it. products.stock stays as the total of the variants, so the
-- public API, the import and the Telegram bot keep working with it:
--   * changing a variant's stock recalculates products.stock;
--   * changing products.stock of a simple product moves the stock into its only variant;
--   * changing products.stock of a product with options is refused (stock is per variant).
-- Option keys are ids of "select" characteristics (custom_fields), values are strings:
--   {"<custom_field_id>": "38", "<custom_field_id>": "чёрный"}.

-- Money and quantity types from AGENTS.md.
alter table products alter column price type numeric(14, 2);
alter table products alter column stock type numeric(14, 3);

alter table products
  add constraint products_sku_format check (char_length(sku) between 1 and 100 and sku = btrim(sku)),
  add constraint products_company_id_id_key unique (company_id, id);

-- At most three axes; keys are characteristic ids, values are trimmed strings of 1..100 characters.
create or replace function catalog_variant_options_ok(options jsonb)
returns boolean
language sql
immutable
as $$
  select case
    when jsonb_typeof(options) <> 'object' then false
    else (select count(*) from jsonb_object_keys(options)) <= 3
      and not exists (
        select 1
        from jsonb_each(options) as item(key, value)
        where item.key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           or jsonb_typeof(item.value) <> 'string'
           or char_length(item.value #>> '{}') not between 1 and 100
           or item.value #>> '{}' <> btrim(item.value #>> '{}')
      )
  end
$$;

create table product_variants (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  product_id uuid not null,
  sku text not null check (char_length(sku) between 1 and 100 and sku = btrim(sku)),
  options jsonb not null default '{}' check (catalog_variant_options_ok(options)),
  -- Null: the product's price.
  price numeric(14, 2) check (price >= 0),
  stock numeric(14, 3) not null default 0 check (stock >= 0),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_variants_product_fk foreign key (company_id, product_id)
    references products(company_id, id) on delete cascade,
  constraint product_variants_company_id_id_key unique (company_id, id),
  constraint product_variants_company_sku_key unique (company_id, sku),
  constraint product_variants_product_options_key unique (product_id, options)
);

create index product_variants_product_idx on product_variants(company_id, product_id, sort_order);
-- Filters like "size 38" (options @> ...) and the characteristic guard below (options ? id).
create index product_variants_options_idx on product_variants using gin (options);

create trigger product_variants_set_updated_at
  before update on product_variants
  for each row execute function set_updated_at();

-- Existing products become simple products with one variant.
insert into product_variants (company_id, product_id, sku, options, stock)
select company_id, id, sku, '{}'::jsonb, stock
from products;

-- products.stock = total of the variants. The product row is locked first, so two variants of
-- one product changed at the same time give the right total.
create or replace function catalog_sync_product_stock(target uuid)
returns void
language plpgsql
as $$
declare
  total numeric(14, 3);
begin
  perform 1 from products where id = target for update;
  if not found then
    return; -- the product is being deleted
  end if;
  select coalesce(sum(stock), 0) into total from product_variants where product_id = target;
  update products set stock = total where id = target and stock is distinct from total;
end;
$$;

create or replace function catalog_variants_after_change()
returns trigger
language plpgsql
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform catalog_sync_product_stock(old.product_id);
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.product_id <> old.product_id) then
    perform catalog_sync_product_stock(new.product_id);
  end if;
  return null;
end;
$$;

create trigger product_variants_sync_stock
  after insert or delete or update of stock, product_id on product_variants
  for each row execute function catalog_variants_after_change();

-- A new product gets its variant right away; the form replaces it when it saves options.
create or replace function catalog_products_after_insert()
returns trigger
language plpgsql
as $$
begin
  insert into product_variants (company_id, product_id, sku, options, stock)
  values (new.company_id, new.id, new.sku, '{}'::jsonb, new.stock);
  return null;
end;
$$;

create trigger products_default_variant
  after insert on products
  for each row execute function catalog_products_after_insert();

-- Direct writes to products.stock and products.sku (import, Telegram bot) reach the variant.
create or replace function catalog_products_after_update()
returns trigger
language plpgsql
as $$
declare
  total numeric(14, 3);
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
      update product_variants set stock = new.stock where product_id = new.id and options = '{}'::jsonb;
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

create trigger products_sync_variant
  after update of stock, sku on products
  for each row execute function catalog_products_after_update();

-- One SKU means one thing: a product's SKU may not be another product's variant SKU and back.
create or replace function catalog_products_check_sku()
returns trigger
language plpgsql
as $$
begin
  if exists (
    select 1 from product_variants
    where company_id = new.company_id and sku = new.sku and product_id <> new.id
  ) then
    raise exception using errcode = 'unique_violation', message = 'sku_taken', detail = new.sku;
  end if;
  return new;
end;
$$;

create trigger products_check_sku
  before insert or update of sku on products
  for each row execute function catalog_products_check_sku();

create or replace function catalog_variants_check_sku()
returns trigger
language plpgsql
as $$
begin
  if exists (
    select 1 from products
    where company_id = new.company_id and sku = new.sku and id <> new.product_id
  ) then
    raise exception using errcode = 'unique_violation', message = 'sku_taken', detail = new.sku;
  end if;
  return new;
end;
$$;

create trigger product_variants_check_sku
  before insert or update of sku, product_id on product_variants
  for each row execute function catalog_variants_check_sku();

-- Checked at commit, when the form has replaced all variants of a product:
-- at least one variant; a variant without options is the only one; all variants use the same
-- characteristics; no more than 500 variants.
create or replace function catalog_check_variant_shape(target uuid)
returns void
language plpgsql
as $$
declare
  variant_count integer;
  plain_count integer;
  axis_sets integer;
begin
  if not exists (select 1 from products where id = target) then
    return; -- deleted together with the product
  end if;

  select
    count(*),
    count(*) filter (where v.options = '{}'::jsonb),
    count(distinct axes.keys)
  into variant_count, plain_count, axis_sets
  from product_variants v
  cross join lateral (
    select coalesce(array_agg(k order by k), '{}'::text[]) as keys
    from jsonb_object_keys(v.options) as k
  ) axes
  where v.product_id = target;

  if variant_count = 0 then
    raise exception using errcode = 'check_violation', message = 'product_without_variants';
  elsif plain_count > 0 and variant_count > 1 then
    raise exception using errcode = 'check_violation', message = 'product_variants_mixed';
  elsif axis_sets > 1 then
    raise exception using errcode = 'check_violation', message = 'product_variant_axes_differ';
  elsif variant_count > 500 then
    raise exception using errcode = 'check_violation', message = 'product_too_many_variants';
  end if;
end;
$$;

create or replace function catalog_variants_check_shape()
returns trigger
language plpgsql
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform catalog_check_variant_shape(old.product_id);
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.product_id <> old.product_id) then
    perform catalog_check_variant_shape(new.product_id);
  end if;
  return null;
end;
$$;

create constraint trigger product_variants_check_shape
  after insert or update or delete on product_variants
  deferrable initially deferred
  for each row execute function catalog_variants_check_shape();

-- A characteristic that is a variant axis keeps its type and can't be deleted.
create or replace function catalog_custom_fields_guard_axis()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' and new.field_type = old.field_type then
    return new;
  end if;
  -- The whole company is being deleted: nothing to protect.
  if not exists (select 1 from companies where id = old.company_id) then
    return coalesce(new, old);
  end if;
  if exists (
    select 1 from product_variants
    where company_id = old.company_id and options ? old.id::text
  ) then
    raise exception using
      errcode = 'check_violation',
      message = 'custom_field_is_variant_axis',
      detail = old.name;
  end if;
  return coalesce(new, old);
end;
$$;

create trigger custom_fields_guard_axis
  before delete or update of field_type on custom_fields
  for each row execute function catalog_custom_fields_guard_axis();
