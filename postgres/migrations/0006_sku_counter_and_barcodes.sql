-- SKUs and barcodes, one rule for every way a product appears (card, import, Telegram bot).
--
-- SKU: <company prefix>-<running number>, e.g. ABC-00124. The number is a counter of the company;
-- the category no longer takes part (a product moved to another category keeps a correct SKU).
-- Existing SKUs stay as they are: they are printed on labels and known to the bots.
--
-- Barcode: every variant (a simple product has one) has its own barcode, unique in the company.
-- By default an in-store EAN-13 starting with 20 (GS1 restricted circulation numbers: free for
-- use inside a shop), e.g. 2000000000015. The manufacturer's EAN-13 / EAN-8 / UPC-A may be
-- typed in instead.

alter table companies
  add column sku_number_digits smallint not null default 5 check (sku_number_digits between 3 and 8),
  add column sku_next_number bigint not null default 1 check (sku_next_number between 1 and 999999999999),
  -- How variant SKUs end: by values (ABC-00124-38) or by number (ABC-00124-1).
  add column variant_sku_mode text not null default 'values' check (variant_sku_mode in ('values', 'number')),
  add column barcode_next_number bigint not null default 1 check (barcode_next_number between 1 and 9999999999);

alter table companies drop column sku_random_digits;

-- Next free SKU of the company. Takes the company row lock, so two products saved at the same
-- time get different numbers; numbers already taken (typed by hand) are skipped.
create or replace function catalog_next_sku(target uuid)
returns text
language plpgsql
as $$
declare
  prefix text;
  digits integer;
  number bigint;
  candidate text;
begin
  loop
    update companies
    set sku_next_number = sku_next_number + 1
    where id = target
    returning sku_prefix, sku_number_digits, sku_next_number - 1 into prefix, digits, number;
    if not found then
      raise exception using errcode = 'foreign_key_violation', message = 'company_not_found';
    end if;
    candidate := upper(prefix) || '-' ||
      case when char_length(number::text) >= digits then number::text else lpad(number::text, digits, '0') end;
    if not exists (select 1 from products where company_id = target and sku = candidate)
       and not exists (select 1 from product_variants where company_id = target and sku = candidate) then
      return candidate;
    end if;
  end loop;
end;
$$;

-- A product inserted without a SKU (import, Telegram bot) gets the next one.
-- The name sorts before products_check_sku, so the SKU exists when that trigger checks it.
create or replace function catalog_products_assign_sku()
returns trigger
language plpgsql
as $$
begin
  if new.sku is null or btrim(new.sku) = '' then
    new.sku := catalog_next_sku(new.company_id);
  end if;
  return new;
end;
$$;

create trigger products_assign_sku
  before insert on products
  for each row execute function catalog_products_assign_sku();

-- GTIN check digit (EAN-8, UPC-A, EAN-13) for the digits without it.
create or replace function catalog_gtin_check_digit(body text)
returns integer
language sql
immutable
as $$
  select (10 - (sum(substr(body, char_length(body) - i + 1, 1)::integer * case when i % 2 = 1 then 3 else 1 end) % 10)) % 10
  from generate_series(1, char_length(body)) as i
$$;

-- Barcodes the shop can print and scan: EAN-8, UPC-A or EAN-13 with a correct check digit.
create or replace function catalog_barcode_ok(code text)
returns boolean
language sql
immutable
as $$
  select case
    when code !~ '^([0-9]{8}|[0-9]{12,13})$' then false
    else catalog_gtin_check_digit(substr(code, 1, char_length(code) - 1)) = substr(code, char_length(code), 1)::integer
  end
$$;

-- Next in-store EAN-13 of the company: 20 + ten-digit counter + check digit.
create or replace function catalog_next_barcode(target uuid)
returns text
language plpgsql
as $$
declare
  number bigint;
  body text;
  candidate text;
begin
  loop
    update companies
    set barcode_next_number = barcode_next_number + 1
    where id = target
    returning barcode_next_number - 1 into number;
    if not found then
      raise exception using errcode = 'foreign_key_violation', message = 'company_not_found';
    end if;
    body := '20' || lpad(number::text, 10, '0');
    candidate := body || catalog_gtin_check_digit(body)::text;
    if not exists (select 1 from product_variants where company_id = target and barcode = candidate) then
      return candidate;
    end if;
  end loop;
end;
$$;

alter table product_variants add column barcode text;

-- Existing variants: oldest products first.
do $$
declare
  item record;
begin
  for item in
    select v.id, v.company_id
    from product_variants v
    join products p on p.id = v.product_id
    order by v.company_id, p.created_at, v.sort_order, v.sku
  loop
    update product_variants set barcode = catalog_next_barcode(item.company_id) where id = item.id;
  end loop;
end;
$$;

-- Empty barcode means "give it the shop's own one", on insert and when cleared later.
create or replace function catalog_variants_assign_barcode()
returns trigger
language plpgsql
as $$
begin
  if new.barcode is null or btrim(new.barcode) = '' then
    new.barcode := catalog_next_barcode(new.company_id);
  end if;
  return new;
end;
$$;

create trigger product_variants_assign_barcode
  before insert or update of barcode on product_variants
  for each row execute function catalog_variants_assign_barcode();

-- The backfill queued the deferred shape checks of 0005; run them now so the table can be altered.
set constraints all immediate;

alter table product_variants
  alter column barcode set not null,
  add constraint product_variants_barcode_format check (catalog_barcode_ok(barcode)),
  add constraint product_variants_company_barcode_key unique (company_id, barcode);
