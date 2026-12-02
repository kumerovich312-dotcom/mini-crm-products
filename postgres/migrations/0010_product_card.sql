-- Stage 1, product card: short and full description, old price, page address and SEO fields,
-- "on the site" flag; photos tied to a variant value (the photo of the black one) and WebP copies.

alter table products
  add column short_description text,
  add column compare_at_price numeric(14, 2),
  add column slug text,
  add column seo_title text,
  add column seo_description text,
  add column show_on_site boolean not null default true;

-- The old price is shown crossed out only while it is above the price, so a price change by an
-- import or the bot never breaks on it.
alter table products
  add constraint products_short_description_length check (char_length(short_description) <= 300),
  add constraint products_description_length check (char_length(description) <= 20000),
  add constraint products_compare_at_price_check check (compare_at_price >= 0),
  add constraint products_slug_format check (char_length(slug) <= 100 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  add constraint products_seo_title_length check (char_length(seo_title) <= 120),
  add constraint products_seo_description_length check (char_length(seo_description) <= 300);

-- Page address: from the name in Latin letters, "-2", "-3"… when the company already has it.
create or replace function catalog_product_slug(target_company uuid, product_name text, exclude_id uuid)
returns text
language plpgsql
as $$
declare
  base text := coalesce(nullif(trim(both '-' from left(catalog_slugify(product_name), 90)), ''), 'product');
  candidate text := base;
  attempt integer := 1;
begin
  while exists (
    select 1 from products
    where company_id = target_company and slug = candidate and id is distinct from exclude_id
  ) loop
    attempt := attempt + 1;
    candidate := base || '-' || attempt;
  end loop;
  return candidate;
end;
$$;

-- Every product has an address: the card, an import and the Telegram bot may leave it empty.
-- Rows inserted earlier by the same statement are visible here, so an import of many
-- products with one name gets "-2", "-3"…
create or replace function catalog_products_fill_slug()
returns trigger
language plpgsql
as $$
begin
  if new.slug is null or new.slug = '' then
    new.slug := catalog_product_slug(new.company_id, new.name, new.id);
  end if;
  return new;
end;
$$;

do $$
declare
  row record;
begin
  for row in select id, company_id, name from products where slug is null order by created_at, id loop
    update products set slug = catalog_product_slug(row.company_id, row.name, row.id) where id = row.id;
  end loop;
end;
$$;

alter table products alter column slug set not null;
create unique index products_company_slug_key on products (company_id, slug);

create trigger products_fill_slug
  before insert or update of slug on products
  for each row execute function catalog_products_fill_slug();

-- A photo may belong to one value of a variant characteristic: colour "чёрный".
-- Deleting the characteristic unties its photos (the value goes together with the field).
alter table product_media
  add column option_field_id uuid references custom_fields(id) on delete set null,
  add column option_value text,
  add constraint product_media_option_check check (
    (option_field_id is null and option_value is null)
    or (option_field_id is not null and char_length(option_value) between 1 and 100)
  );

create or replace function catalog_media_untie_option()
returns trigger
language plpgsql
as $$
begin
  if new.option_field_id is null then
    new.option_value := null;
  end if;
  return new;
end;
$$;

create trigger product_media_untie_option
  before update of option_field_id on product_media
  for each row execute function catalog_media_untie_option();

create index product_media_product_order_idx on product_media (product_id, sort_order);

-- Search: the short description counts with the category and characteristics (weight C).
create or replace function catalog_index_products(targets uuid[])
returns void
language plpgsql
as $$
begin
  if coalesce(cardinality(targets), 0) = 0 then
    return;
  end if;

  delete from product_search s
  where s.product_id = any(targets)
    and not exists (select 1 from products p where p.id = s.product_id);

  -- Grouped by product rather than looked up product by product: the same plan for one product
  -- and for an import of thousands.
  with target as (
    select p.id, p.company_id, p.category_id, p.name, p.sku, p.keywords, p.description, p.short_description,
           coalesce(p.category_id, '00000000-0000-0000-0000-000000000000') as category_key
    from products p
    where p.id = any(targets)
  ),
  target_categories as (
    select distinct company_id, category_id, category_key from target
  ),
  category_names as (
    select c.company_id, c.category_key, catalog_category_path_names(c.company_id, c.category_id) as names
    from target_categories c
  ),
  -- The characteristics of each category: values of the others are kept but not searched.
  category_fields as (
    select c.company_id, c.category_key, f.field_id
    from target_categories c
    cross join lateral catalog_category_field_ids(c.company_id, c.category_id) as f(field_id)
  ),
  field_values as (
    select v.product_id, string_agg(coalesce(v.value_text, trim_scale(v.value_number)::text), ' ') as text
    from product_custom_values v
    join target p on p.id = v.product_id and p.company_id = v.company_id
    join category_fields f
      on f.company_id = p.company_id and f.category_key = p.category_key and f.field_id = v.custom_field_id
    where v.product_id = any(targets)
    group by v.product_id
  ),
  -- Sizes, colours… of the variants, and their SKUs and barcodes.
  option_values as (
    select v.product_id, string_agg(distinct o.value, ' ') as text
    from product_variants v
    cross join lateral jsonb_each_text(v.options) as o
    where v.product_id = any(targets)
    group by v.product_id
  ),
  variant_codes as (
    select v.product_id, array_agg(lower(v.sku)) || array_agg(v.barcode) as list
    from product_variants v
    where v.product_id = any(targets)
    group by v.product_id
  ),
  source as (
    select
      p.id,
      p.company_id,
      catalog_search_normalize(p.name) as name,
      catalog_search_normalize(array_to_string(p.keywords, ' ')) as keywords,
      catalog_search_normalize(concat_ws(' ', n.names, fv.text, ov.text, p.short_description)) as details,
      catalog_search_normalize(left(coalesce(p.description, ''), 5000)) as description,
      array(
        select distinct code from unnest(lower(p.sku) || coalesce(vc.list, '{}')) as code where code <> '' order by code
      ) as codes
    from target p
    left join category_names n on n.company_id = p.company_id and n.category_key = p.category_key
    left join field_values fv on fv.product_id = p.id
    left join option_values ov on ov.product_id = p.id
    left join variant_codes vc on vc.product_id = p.id
  ),
  documents as (
    select
      id,
      company_id,
      codes,
      setweight(to_tsvector('russian', name), 'A')
        -- "UIT-0124-42" as "uit 0124 42": the parser would read "-0124" as a negative number.
        || setweight(to_tsvector('simple', translate(array_to_string(codes, ' '), '-_./', '    ')), 'A')
        || setweight(to_tsvector('russian', keywords), 'B')
        || setweight(to_tsvector('simple', catalog_search_latin(name || ' ' || keywords)), 'B')
        || setweight(to_tsvector('russian', details), 'C')
        || setweight(to_tsvector('russian', description), 'D') as document,
      concat_ws(' ', name, keywords, details, catalog_search_latin(name || ' ' || keywords)) as vocabulary
    from source
  ),
  indexed as (
    insert into product_search as s (product_id, company_id, document, codes)
    select id, company_id, document, codes from documents
    on conflict (product_id) do update
      set document = excluded.document, codes = excluded.codes
      where s.document is distinct from excluded.document or s.codes is distinct from excluded.codes
  )
  insert into search_words (company_id, word)
  select distinct d.company_id, w.word
  from documents d
  cross join lateral regexp_split_to_table(d.vocabulary, '[^[:alnum:]]+') as w(word)
  where char_length(w.word) between 3 and 40 and w.word !~ '^[0-9]+$'
  on conflict do nothing;
end;
$$;

create or replace function catalog_products_search_updated()
returns trigger
language plpgsql
as $$
begin
  perform catalog_index_products(array(
    select n.id
    from changed n
    join changed_before o on o.id = n.id
    where (n.name, n.sku, n.keywords, n.description, n.short_description, n.category_id)
      is distinct from (o.name, o.sku, o.keywords, o.description, o.short_description, o.category_id)
  ));
  return null;
end;
$$;
