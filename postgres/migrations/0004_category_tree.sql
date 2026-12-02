-- Stage 1: category tree (up to three levels) and category page fields for the website.
-- The three-digit code stays unique per company because it is part of the product SKU.

-- Latin page address from a Russian or Kyrgyz name: "Женская обувь" -> "zhenskaya-obuv".
-- The same rules live in src/modules/catalog/category-tree.ts (slugify) for new categories.
create or replace function catalog_slugify(value text) returns text
language sql immutable parallel safe
as $$
  select trim(both '-' from left(trim(both '-' from regexp_replace(
    translate(
      replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(
        lower(coalesce(value, '')),
        'щ', 'shch'), 'ж', 'zh'), 'ч', 'ch'), 'ш', 'sh'), 'ю', 'yu'), 'я', 'ya'),
        'х', 'kh'), 'ц', 'ts'), 'ё', 'yo'), 'ң', 'ng'),
      'абвгдезийклмнопрстуфыэөүъь', 'abvgdeziyklmnoprstufyeou'),
    '[^a-z0-9]+', '-', 'g')), 80))
$$;

alter table categories
  add column if not exists parent_id uuid,
  add column if not exists slug text,
  add column if not exists description text,
  add column if not exists image_path text,
  add column if not exists seo_title text,
  add column if not exists seo_description text;

-- Existing categories get an address from their name; a repeated name gets its code appended.
update categories set slug = coalesce(nullif(catalog_slugify(name), ''), 'category-' || code) where slug is null;
update categories c set slug = c.slug || '-' || c.code
where exists (select 1 from categories d where d.company_id = c.company_id and d.slug = c.slug and d.id <> c.id);

alter table categories
  alter column slug set not null,
  add constraint categories_slug_check check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 100),
  add constraint categories_description_check check (description is null or length(description) <= 5000),
  add constraint categories_image_path_check check (image_path is null or length(image_path) between 1 and 500),
  add constraint categories_seo_title_check check (seo_title is null or length(seo_title) <= 120),
  add constraint categories_seo_description_check check (seo_description is null or length(seo_description) <= 300),
  add constraint categories_parent_not_self check (parent_id is null or parent_id <> id),
  add constraint categories_company_id_id_key unique (company_id, id),
  add constraint categories_company_id_slug_key unique (company_id, slug);

-- The parent must belong to the same company. "No action" (not "restrict") so that deleting
-- a company removes parents and children in one statement.
alter table categories
  add constraint categories_parent_fkey foreign key (company_id, parent_id) references categories (company_id, id);

-- The same name may repeat under different parents ("Мужская > Кроссовки", "Женская > Кроссовки").
alter table categories drop constraint if exists categories_company_id_name_key;
alter table categories
  add constraint categories_company_parent_name_key unique nulls not distinct (company_id, parent_id, name);

create index if not exists categories_company_parent_idx on categories (company_id, parent_id, sort_order);

-- No loops and no more than three levels, whoever writes the row (dashboard, import, bot).
create or replace function categories_check_tree() returns trigger
language plpgsql
as $$
declare
  parent_depth integer := 0;
  makes_loop boolean := false;
  branch_height integer := 0;
begin
  if new.parent_id is null then
    return new;
  end if;

  -- One structure change per company at a time, so two moves cannot build a loop together.
  perform pg_advisory_xact_lock(7310002, hashtext(new.company_id::text));

  with recursive up as (
    select c.id, c.parent_id, 1 as depth
    from categories c
    where c.id = new.parent_id and c.company_id = new.company_id
    union all
    select c.id, c.parent_id, up.depth + 1
    from categories c
    join up on c.id = up.parent_id
    where up.depth < 5
  )
  select coalesce(max(depth), 0), coalesce(bool_or(id = new.id), false)
  into parent_depth, makes_loop
  from up;

  if makes_loop then
    raise exception using errcode = 'check_violation', message = 'category_tree_loop';
  end if;

  if tg_op = 'UPDATE' then
    with recursive down as (
      select c.id, 1 as height
      from categories c
      where c.parent_id = new.id and c.company_id = new.company_id
      union all
      select c.id, down.height + 1
      from categories c
      join down on c.parent_id = down.id
      where down.height < 5
    )
    select coalesce(max(height), 0) into branch_height from down;
  end if;

  if parent_depth + 1 + branch_height > 3 then
    raise exception using errcode = 'check_violation', message = 'category_tree_depth';
  end if;

  return new;
end
$$;

drop trigger if exists categories_check_tree on categories;
create trigger categories_check_tree
  before insert or update of parent_id on categories
  for each row execute function categories_check_tree();
