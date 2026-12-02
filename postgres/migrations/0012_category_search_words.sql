-- Stage 1: words a category is also searched by ("кроссы", "беговушки" for «Кроссовки»).
-- They are written once per category and find every product in it and in its subcategories:
-- the search document of a product already holds the names of its category and its parents.

alter table categories
  add column search_words text[] not null default '{}',
  add constraint categories_search_words_check check (
    cardinality(search_words) <= 30
    and array_position(search_words, null) is null
    and array_position(search_words, '') is null
    and char_length(array_to_string(search_words, ' ')) <= 2000
  );

-- Names and search words of a category and its parents: "Кроссовки кроссы беговушки Обувь".
create or replace function catalog_category_path_names(target_company uuid, target_category uuid)
returns text
language sql
stable
as $$
  with recursive chain as (
    select c.id, c.parent_id, c.name, c.search_words from categories c
    where c.company_id = target_company and c.id = target_category
    union all
    select c.id, c.parent_id, c.name, c.search_words
    from categories c
    join chain on c.id = chain.parent_id
    where c.company_id = target_company
  )
  select string_agg(concat_ws(' ', name, nullif(array_to_string(search_words, ' '), '')), ' ') from chain
$$;

-- New search words rebuild the products of the category and its subcategories, like a rename does.
drop trigger categories_search_index on categories;

create trigger categories_search_index
  after update of name, parent_id, search_words on categories
  for each row
  when (
    old.name is distinct from new.name
    or old.parent_id is distinct from new.parent_id
    or old.search_words is distinct from new.search_words
  )
  execute function catalog_categories_search_changed();
