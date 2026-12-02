-- Stage 1, big catalog imports: an import remembers how it wrote (mode, the file's columns) and how
-- many rows it skipped on purpose; SKUs are looked up case-insensitively without reading the whole catalog.

alter table imports
  add column mode text not null default 'upsert',
  add column columns text[] not null default '{}',
  add column skipped_rows integer not null default 0,
  add constraint imports_mode_check check (mode in ('upsert', 'update', 'create')),
  add constraint imports_columns_check check (cardinality(columns) <= 300),
  add constraint imports_skipped_rows_check check (skipped_rows >= 0);

-- The import and the photo archive match "uit-0124" to UIT-0124.
create index products_company_upper_sku_idx on products (company_id, upper(sku));
create index product_variants_company_upper_sku_idx on product_variants (company_id, upper(sku));

-- Search index: an import writes a product in up to four statements (product, its variant, barcode,
-- characteristics), and each would index it again. The import turns indexing off for its
-- transaction (set local catalog.defer_search_index = 'on') and indexes the batch's products at
-- once with catalog_index_products_now() before it commits.
-- The indexing itself now lives in catalog_index_products_now(): change that one, not the wrapper.
alter function catalog_index_products(uuid[]) rename to catalog_index_products_now;

create function catalog_index_products(targets uuid[])
returns void
language plpgsql
as $$
begin
  if current_setting('catalog.defer_search_index', true) = 'on' then
    return;
  end if;
  perform catalog_index_products_now(targets);
end;
$$;
