-- Minimum stock: the «Мин.» column in «Остатки». At or below it the goods are «мало» — time to reorder.
--
-- One number per variant (size, colour) for all points together. No row — no minimum set: then
-- the old rule stays, a product is «мало» with 1–3 pieces in all. A minimum of 0 turns the warning off.

create table stock_minimums (
  company_id uuid not null references companies(id) on delete cascade,
  variant_id uuid not null,
  quantity numeric(14, 3) not null check (quantity >= 0 and quantity < 100000000000),
  updated_at timestamptz not null default now(),
  updated_by uuid references users(id) on delete set null,
  primary key (company_id, variant_id),
  constraint stock_minimums_variant_fk foreign key (company_id, variant_id)
    references product_variants(company_id, id) on delete cascade
);

-- «Мало» for a product: something is left, and
--   * when any of its variants has a minimum — some sold variant is at or below its minimum
--     (a size at 0 counts: the product is there, that size has to be ordered);
--   * otherwise — 1–3 pieces of the product in all, as before minimums.
-- One rule for «Остатки», the product list filter and the summary on «Главная».
create or replace function stock_product_is_low(p_company uuid, p_product uuid, p_stock numeric)
returns boolean
language sql
stable
as $$
  select p_stock > 0 and coalesce(
    (select bool_or(m.quantity > 0 and v.stock <= m.quantity and (v.is_active or v.options = '{}'::jsonb))
     from stock_minimums m
     join product_variants v on v.company_id = m.company_id and v.id = m.variant_id
     where m.company_id = p_company and v.product_id = p_product),
    p_stock <= 3
  )
$$;
