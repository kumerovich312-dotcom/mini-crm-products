-- Label templates: every shop sets up its own labels (size, what is printed, font sizes).
-- Labels are printed on a thermal roll (one label per page) or on an A4 sheet; on a sheet the
-- number of labels across and down follows from the size (70 x 37 mm -> 3 x 8 = 24).
-- Every company has at least one template and exactly one default (kept by the code; the database
-- allows at most one default).

create table label_templates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  paper text not null default 'roll' check (paper in ('roll', 'a4')),
  width_mm numeric(4, 1) not null check (width_mm between 15 and 150),
  height_mm numeric(4, 1) not null check (height_mm between 10 and 150),
  padding_mm numeric(3, 1) not null default 1.5 check (padding_mm between 0 and 5),
  align text not null default 'left' check (align in ('left', 'center')),
  show_company boolean not null default false,
  show_name boolean not null default true,
  name_lines smallint not null default 2 check (name_lines between 1 and 4),
  show_variant boolean not null default true,
  show_price boolean not null default true,
  show_sku boolean not null default true,
  show_barcode boolean not null default true,
  show_barcode_digits boolean not null default true,
  font_pt numeric(3, 1) not null default 8 check (font_pt between 4 and 20),
  price_pt numeric(3, 1) not null default 13 check (price_pt between 4 and 40),
  barcode_height_mm numeric(4, 1) not null default 13 check (barcode_height_mm between 4 and 80),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  unique (company_id, name),
  -- A label on a sheet must fit on A4 (210 x 297 mm).
  constraint label_templates_fits_a4 check (paper = 'roll' or (width_mm <= 210 and height_mm <= 297)),
  constraint label_templates_prints_something check (
    show_company or show_name or show_variant or show_price or show_sku or show_barcode
  )
);

create unique index label_templates_one_default on label_templates (company_id) where is_default;

create trigger label_templates_set_updated_at
  before update on label_templates
  for each row execute function set_updated_at();

-- Starter templates of a company: a usual thermal label (default), a small one and an A4 sheet.
create or replace function catalog_seed_label_templates(target uuid)
returns void
language sql
as $$
  insert into label_templates
    (company_id, name, paper, width_mm, height_mm, padding_mm, name_lines, show_sku,
     font_pt, price_pt, barcode_height_mm, is_default)
  values
    (target, 'Обычная 58 × 40', 'roll', 58, 40, 1.5, 2, true, 8, 13, 13, true),
    (target, 'Маленькая 30 × 20', 'roll', 30, 20, 1, 1, false, 5.5, 7.5, 7, false),
    (target, 'Лист A4, 70 × 37', 'a4', 70, 37, 1.5, 2, true, 8, 13, 12, false)
  on conflict (company_id, name) do nothing
$$;

select catalog_seed_label_templates(id) from companies;

-- New companies get the starter templates too.
create or replace function catalog_companies_seed_labels()
returns trigger
language plpgsql
as $$
begin
  perform catalog_seed_label_templates(new.id);
  return new;
end;
$$;

create trigger companies_seed_label_templates
  after insert on companies
  for each row execute function catalog_companies_seed_labels();
