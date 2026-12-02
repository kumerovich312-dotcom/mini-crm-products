-- Product search: Russian word forms ("кроссовка" finds "кроссовки"), word starts, typos
-- ("кросовки"), the other alphabet ("самсунг" finds "Samsung"), the shop's synonyms ("найк = nike")
-- and exact SKU / barcode hits. One search for the dashboard, the public API and the staff Telegram
-- bot: catalog_search_products().
--
-- product_search keeps one full-text document per product, kept current by statement triggers on
-- products, variants, characteristic values, category names and characteristic categories.
-- search_words is the shop's vocabulary: a searched word that is not in it is corrected to the
-- closest words in it (pg_trgm) before the full-text search. Stock and status are not indexed:
-- callers filter and sort by them on products.

create extension if not exists pg_trgm;

-- Lower case, "ё" as "е", trimmed: the form every indexed text and every query is compared in.
create or replace function catalog_search_normalize(value text)
returns text
language sql
immutable
parallel safe
as $$
  select translate(lower(btrim(coalesce(value, ''))), 'ё', 'е')
$$;

-- Each word in Latin letters: "Самсунг Галакси" → "samsung galaksi" (catalog_slugify() of 0004).
create or replace function catalog_search_latin(value text)
returns text
language sql
immutable
parallel safe
as $$
  select coalesce(string_agg(catalog_slugify(word), ' '), '')
  from regexp_split_to_table(catalog_search_normalize(value), '[^[:alnum:]]+') as word
  where word <> ''
$$;

-- Names of a category and its parents: "Кроссовки Обувь".
create or replace function catalog_category_path_names(target_company uuid, target_category uuid)
returns text
language sql
stable
as $$
  with recursive chain as (
    select c.id, c.parent_id, c.name from categories c
    where c.company_id = target_company and c.id = target_category
    union all
    select c.id, c.parent_id, c.name
    from categories c
    join chain on c.id = chain.parent_id
    where c.company_id = target_company
  )
  select string_agg(name, ' ') from chain
$$;

-- A category and all its subcategories (several roots at once): for the category filter.
create or replace function catalog_category_subtree(target_company uuid, roots uuid[])
returns setof uuid
language sql
stable
as $$
  with recursive tree as (
    select c.id from categories c where c.company_id = target_company and c.id = any(roots)
    union
    select c.id from categories c join tree on c.parent_id = tree.id where c.company_id = target_company
  )
  select id from tree
$$;

create table product_search (
  product_id uuid primary key,
  company_id uuid not null,
  -- Weights: A name and codes, B keywords and the name in Latin letters,
  -- C category, characteristics, sizes and colours, D description.
  document tsvector not null,
  -- SKUs and barcodes of the product and its variants, lower case: exact hits come first.
  codes text[] not null,
  constraint product_search_product_fkey foreign key (company_id, product_id)
    references products (company_id, id) on delete cascade
);

create index product_search_company_idx on product_search (company_id);
create index product_search_document_idx on product_search using gin (document);
create index product_search_codes_idx on product_search using gin (codes);

-- Words of a shop's names, keywords, categories and characteristics. Only added: a word that is
-- gone from the catalog at worst suggests a correction that then finds nothing.
create table search_words (
  company_id uuid not null references companies(id) on delete cascade,
  -- Byte order, so that "words starting with …" is a range of the primary key.
  word text collate "C" not null check (char_length(word) between 3 and 40),
  primary key (company_id, word)
);

create index search_words_trgm_idx on search_words using gin (word gin_trgm_ops);

-- Synonyms of a shop: words of one group are searched as one ("найк", "nike", "найки").
-- One word per row, so that a word belongs to one group only.
create table search_synonym_words (
  company_id uuid not null references companies(id) on delete cascade,
  group_id uuid not null,
  word text not null check (
    word = catalog_search_normalize(word) and char_length(word) between 1 and 60 and word !~ '[^[:alnum:]]'
  ),
  created_at timestamptz not null default now(),
  primary key (company_id, word)
);

create index search_synonym_words_group_idx on search_synonym_words (company_id, group_id);

-- (Re)builds the documents of these products, drops those of deleted ones, adds new words to
-- the vocabulary. One statement for any number of products (import, bulk changes).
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
    select p.id, p.company_id, p.category_id, p.name, p.sku, p.keywords, p.description,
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
      catalog_search_normalize(concat_ws(' ', n.names, fv.text, ov.text)) as details,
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

-- Products: new ones, and changes of what is searched (stock and price changes are skipped).
create or replace function catalog_products_search_inserted()
returns trigger
language plpgsql
as $$
begin
  perform catalog_index_products(array(select id from changed));
  return null;
end;
$$;

create trigger products_search_insert
  after insert on products
  referencing new table as changed
  for each statement execute function catalog_products_search_inserted();

create or replace function catalog_products_search_updated()
returns trigger
language plpgsql
as $$
begin
  perform catalog_index_products(array(
    select n.id
    from changed n
    join changed_before o on o.id = n.id
    where (n.name, n.sku, n.keywords, n.description, n.category_id)
      is distinct from (o.name, o.sku, o.keywords, o.description, o.category_id)
  ));
  return null;
end;
$$;

create trigger products_search_update
  after update on products
  referencing old table as changed_before new table as changed
  for each statement execute function catalog_products_search_updated();

-- Variants and characteristic values: rebuild their products. A product being created is indexed
-- by its own trigger once its first variant is in, so rows of products not indexed yet are skipped.
create or replace function catalog_variants_search_changed()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' then
    perform catalog_index_products(array(
      select distinct x.product_id
      from changed n
      join changed_before o on o.id = n.id
      cross join lateral (values (n.product_id), (o.product_id)) as x(product_id)
      where (n.product_id, n.options, n.sku, n.barcode) is distinct from (o.product_id, o.options, o.sku, o.barcode)
    ));
  else
    perform catalog_index_products(array(
      select distinct c.product_id from changed c
      where exists (select 1 from product_search s where s.product_id = c.product_id)
    ));
  end if;
  return null;
end;
$$;

create trigger product_variants_search_insert
  after insert on product_variants
  referencing new table as changed
  for each statement execute function catalog_variants_search_changed();

create trigger product_variants_search_update
  after update on product_variants
  referencing old table as changed_before new table as changed
  for each statement execute function catalog_variants_search_changed();

create trigger product_variants_search_delete
  after delete on product_variants
  referencing old table as changed
  for each statement execute function catalog_variants_search_changed();

create or replace function catalog_custom_values_search_changed()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' then
    perform catalog_index_products(array(
      select distinct x.product_id
      from changed n
      join changed_before o on o.id = n.id
      cross join lateral (values (n.product_id), (o.product_id)) as x(product_id)
      where (n.product_id, n.custom_field_id, n.value_text, n.value_number)
        is distinct from (o.product_id, o.custom_field_id, o.value_text, o.value_number)
    ));
  else
    perform catalog_index_products(array(
      select distinct c.product_id from changed c
      where exists (select 1 from product_search s where s.product_id = c.product_id)
    ));
  end if;
  return null;
end;
$$;

create trigger product_custom_values_search_insert
  after insert on product_custom_values
  referencing new table as changed
  for each statement execute function catalog_custom_values_search_changed();

create trigger product_custom_values_search_update
  after update on product_custom_values
  referencing old table as changed_before new table as changed
  for each statement execute function catalog_custom_values_search_changed();

create trigger product_custom_values_search_delete
  after delete on product_custom_values
  referencing old table as changed
  for each statement execute function catalog_custom_values_search_changed();

-- A renamed or moved category: rebuild the products in it and in its subcategories.
create or replace function catalog_categories_search_changed()
returns trigger
language plpgsql
as $$
begin
  perform catalog_index_products(array(
    select p.id from products p
    where p.company_id = new.company_id
      and p.category_id in (select catalog_category_subtree(new.company_id, array[new.id]))
  ));
  return null;
end;
$$;

create trigger categories_search_index
  after update of name, parent_id on categories
  for each row
  when (old.name is distinct from new.name or old.parent_id is distinct from new.parent_id)
  execute function catalog_categories_search_changed();

-- A characteristic got or lost categories: its values may now count or not.
create or replace function catalog_field_categories_search_changed()
returns trigger
language plpgsql
as $$
begin
  perform catalog_index_products(array(
    select distinct v.product_id
    from product_custom_values v
    where v.custom_field_id in (select custom_field_id from changed)
  ));
  return null;
end;
$$;

create trigger custom_field_categories_search_insert
  after insert on custom_field_categories
  referencing new table as changed
  for each statement execute function catalog_field_categories_search_changed();

create trigger custom_field_categories_search_delete
  after delete on custom_field_categories
  referencing old table as changed
  for each statement execute function catalog_field_categories_search_changed();

-- One searched word as a tsquery: its word forms ("кроссовки" → кроссовк) and the words of its
-- synonym group, each also as a word start. With corrected, a word the shop doesn't have
-- ("кросовки", "самсунг") also gets the closest words of the vocabulary ("кроссовки", "samsung").
-- Null for a stop word ("для", "и"): it doesn't narrow the search.
create or replace function catalog_search_word_query(target_company uuid, search_word text, corrected boolean)
returns tsquery
language plpgsql
stable
as $$
declare
  latin text := catalog_search_latin(search_word);
  alternatives text[];
  alternative text;
  lexemes text;
  options text[] := '{}';
begin
  if numnode(to_tsquery('russian', quote_literal(search_word))) = 0 then
    return null;
  end if;

  alternatives := array(
    select search_word
    union
    select w.word
    from search_synonym_words w
    where w.company_id = target_company
      and w.group_id in (
        select g.group_id from search_synonym_words g where g.company_id = target_company and g.word = search_word
      )
  );

  if corrected
     and cardinality(alternatives) = 1
     and char_length(search_word) >= 3
     and search_word !~ '^[0-9]+$'
     -- Known: some word of the shop starts like the searched word or like its stem.
     and not exists (
       select 1
       from unnest(tsvector_to_array(to_tsvector('russian', search_word)) || search_word) as l(prefix)
       where exists (
         select 1 from search_words w
         where w.company_id = target_company
           and w.word >= l.prefix collate "C"
           and w.word < (l.prefix || chr(1114111)) collate "C"
       )
     )
  then
    alternatives := alternatives || array(
      select w.word
      from search_words w
      where w.company_id = target_company
        and (w.word % search_word or w.word % latin)
        and greatest(similarity(w.word, search_word), similarity(w.word, latin)) >= 0.4
      order by greatest(similarity(w.word, search_word), similarity(w.word, latin)) desc, w.word
      limit 3
    );
  end if;

  foreach alternative in array alternatives loop
    select string_agg(quote_literal(l) || ':*', ' & ') into lexemes
    from unnest(tsvector_to_array(to_tsvector('russian', alternative))) as l;
    if lexemes is not null then
      options := options || ('(' || lexemes || ')');
    end if;
  end loop;

  if cardinality(options) = 0 then
    return null;
  end if;
  -- Lexemes are already normalized: read them as they are.
  return array_to_string(options, ' | ')::tsquery;
end;
$$;

-- Products of a shop matching a search, in three steps:
--   1. the whole search is a SKU or barcode of a product or of its variant: that product only;
--   2. products with every word of the search (word form, word start, synonym, typo correction);
--   3. when no product has them all: products with some of the words.
-- Columns: exact (step 1); all_words (steps 1–2); word_match (every word found as typed, without
-- a correction); matched (how many words are found); score (relevance, a word in the name counts most).
-- Callers join products, filter (category, price, stock…), sort and page.
create or replace function catalog_search_products(target_company uuid, search text)
returns table (product_id uuid, exact boolean, all_words boolean, word_match boolean, matched integer, score real)
language plpgsql
stable
as $$
declare
  normalized text := catalog_search_normalize(search);
  token text;
  strict_query tsquery;
  strict_queries tsquery[] := '{}';
  loose_queries tsquery[] := '{}';
  every_word tsquery;
  any_word tsquery;
begin
  if normalized = '' then
    return;
  end if;

  return query
    select s.product_id, true, true, true, 0, 1::real
    from product_search s
    where s.company_id = target_company and s.codes @> array[normalized];
  if found then
    return;
  end if;

  for token in
    select t from regexp_split_to_table(normalized, '[^[:alnum:]]+') as t where t <> '' limit 8
  loop
    strict_query := catalog_search_word_query(target_company, token, false);
    continue when strict_query is null;
    strict_queries := strict_queries || strict_query;
    loose_queries := loose_queries || catalog_search_word_query(target_company, token, true);
  end loop;

  if cardinality(loose_queries) = 0 then
    return;
  end if;
  select string_agg('(' || q::text || ')', ' & ')::tsquery,
         string_agg('(' || q::text || ')', ' | ')::tsquery
    into every_word, any_word
  from unnest(loose_queries) as q;

  return query
    select s.product_id,
           false,
           true,
           (select bool_and(s.document @@ q) from unnest(strict_queries) as q),
           cardinality(loose_queries),
           ts_rank_cd(s.document, any_word)
    from product_search s
    where s.company_id = target_company and s.document @@ every_word;
  if found or cardinality(loose_queries) = 1 then
    return;
  end if;

  return query
    select s.product_id,
           false,
           false,
           false,
           (select count(*) from unnest(loose_queries) as q where s.document @@ q)::integer,
           ts_rank_cd(s.document, any_word)
    from product_search s
    where s.company_id = target_company and s.document @@ any_word;
end;
$$;

-- Documents and vocabulary for the products already there.
select catalog_index_products(array(select id from products));
