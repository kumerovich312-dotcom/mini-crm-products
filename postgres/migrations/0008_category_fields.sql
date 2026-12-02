-- Characteristics by category: shoes have "Размер обуви" and "Материал", phones have "Память".
-- A characteristic without categories applies to every product. One with categories applies to
-- products of those categories and of their subcategories ("Обувь" covers "Обувь > Кроссовки").
-- Values of a characteristic that doesn't apply to the product's category stay in the database
-- but are not shown, sent to the API or required; they come back if the category changes back.

alter table custom_fields add constraint custom_fields_company_id_id_key unique (company_id, id);

create table custom_field_categories (
  company_id uuid not null references companies(id) on delete cascade,
  custom_field_id uuid not null,
  category_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (custom_field_id, category_id),
  -- Field and category of the same company; deleting either removes the link.
  constraint custom_field_categories_field_fkey foreign key (company_id, custom_field_id)
    references custom_fields (company_id, id) on delete cascade,
  constraint custom_field_categories_category_fkey foreign key (company_id, category_id)
    references categories (company_id, id) on delete cascade
);

create index custom_field_categories_category_idx on custom_field_categories (company_id, category_id);

-- Ids of the characteristics that apply to a category: those for every category, and those linked
-- to the category or to one of its parents. A null category gets only those for every category.
create or replace function catalog_category_field_ids(target_company uuid, target_category uuid)
returns setof uuid
language sql
stable
as $$
  with recursive chain as (
    select id, parent_id from categories where company_id = target_company and id = target_category
    union all
    select c.id, c.parent_id
    from categories c
    join chain on c.id = chain.parent_id
    where c.company_id = target_company
  )
  select f.id
  from custom_fields f
  where f.company_id = target_company
    and (
      not exists (select 1 from custom_field_categories l where l.custom_field_id = f.id)
      or exists (
        select 1 from custom_field_categories l join chain on chain.id = l.category_id
        where l.custom_field_id = f.id
      )
    )
$$;
