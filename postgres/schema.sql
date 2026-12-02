create extension if not exists pgcrypto;

create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function generate_company_code()
returns text
language plpgsql
as $$
declare
  candidate text;
begin
  loop
    candidate := lpad(floor(random() * 1000000)::int::text, 6, '0');
    exit when not exists (select 1 from companies where company_code = candidate);
  end loop;
  return candidate;
end;
$$;

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  sku_prefix text not null check (sku_prefix ~ '^[A-Za-z0-9]{2,6}$'),
  sku_random_digits integer not null default 4 check (sku_random_digits in (4, 5, 6)),
  company_code text not null unique default generate_company_code(),
  currency text not null default 'KGS',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users(id) on delete cascade,
  company_id uuid not null references companies(id) on delete cascade,
  email text not null unique,
  full_name text,
  role text not null default 'owner' check (role in ('owner', 'admin', 'member')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists categories (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null,
  code text not null check (code ~ '^[0-9]{3}$'),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, name),
  unique (company_id, code)
);

create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  category_id uuid references categories(id) on delete set null,
  name text not null,
  sku text not null,
  price numeric(12, 2) not null default 0 check (price >= 0),
  stock integer not null default 0 check (stock >= 0),
  status text not null default 'draft' check (status in ('active', 'hidden', 'out_of_stock', 'draft')),
  description text,
  keywords text[] not null default '{}',
  is_visible_in_api boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, sku)
);

create table if not exists product_media (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  media_type text not null check (media_type in ('photo', 'video')),
  original_url text not null,
  processed_url text,
  thumbnail_url text,
  file_name text,
  file_size_bytes bigint check (file_size_bytes is null or file_size_bytes >= 0),
  status text not null default 'uploaded' check (status in ('uploaded', 'processing', 'ready', 'failed')),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists custom_fields (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null,
  key text not null check (key ~ '^[A-Za-z0-9_]+$'),
  field_type text not null check (field_type in ('text', 'number', 'select', 'boolean')),
  unit text,
  options jsonb,
  is_required boolean not null default false,
  is_visible_in_api boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, name),
  unique (company_id, key)
);

create table if not exists product_custom_values (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  custom_field_id uuid not null references custom_fields(id) on delete cascade,
  value_text text,
  value_number numeric(12, 2),
  value_boolean boolean,
  value_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (product_id, custom_field_id)
);

create table if not exists api_keys (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null,
  token_hash text not null unique,
  token_prefix text not null,
  is_active boolean not null default true,
  last_used_at timestamptz,
  daily_limit integer not null default 5000 check (daily_limit > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, name)
);

create table if not exists imports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  file_name text not null,
  file_url text,
  file_size_bytes bigint check (file_size_bytes is null or file_size_bytes >= 0),
  status text not null default 'uploaded' check (status in ('uploaded', 'preview', 'mapping', 'validating', 'completed', 'failed')),
  total_rows integer not null default 0,
  success_rows integer not null default 0,
  error_rows integer not null default 0,
  created_products integer not null default 0,
  updated_products integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists import_errors (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  import_id uuid not null references imports(id) on delete cascade,
  row_number integer not null check (row_number > 0),
  field_name text not null,
  raw_value text,
  error_message text not null,
  recommendation text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists telegram_connection_codes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  code text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists telegram_connections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  telegram_chat_id text not null,
  telegram_user_id text,
  telegram_username text,
  is_active boolean not null default true,
  active_screen_message_id integer,
  last_menu_message_id integer,
  last_bot_message_id integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, telegram_chat_id)
);

create table if not exists telegram_product_drafts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  telegram_chat_id text not null,
  mode text not null default 'idle',
  step text not null default 'idle',
  step_history jsonb not null default '[]'::jsonb,
  category_id uuid references categories(id) on delete set null,
  product_id uuid references products(id) on delete set null,
  name text,
  price numeric(12, 2) not null default 0,
  stock integer not null default 0,
  description text,
  keywords text[] not null default '{}',
  media jsonb not null default '[]'::jsonb,
  custom_values jsonb not null default '{}'::jsonb,
  edit_field text,
  created_product_id uuid references products(id) on delete set null,
  status text not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists profiles_company_id_idx on profiles(company_id);
create index if not exists sessions_user_id_idx on sessions(user_id);
create index if not exists sessions_expires_at_idx on sessions(expires_at);
create index if not exists categories_company_sort_order_idx on categories(company_id, sort_order);
create index if not exists products_company_status_idx on products(company_id, status);
create index if not exists products_company_category_id_idx on products(company_id, category_id);
create index if not exists products_company_is_visible_in_api_idx on products(company_id, is_visible_in_api);
create index if not exists products_keywords_gin_idx on products using gin(keywords);
create index if not exists product_media_company_product_id_idx on product_media(company_id, product_id);
create index if not exists custom_fields_company_sort_order_idx on custom_fields(company_id, sort_order);
create index if not exists product_custom_values_company_product_id_idx on product_custom_values(company_id, product_id);
create index if not exists imports_company_status_idx on imports(company_id, status);
create index if not exists import_errors_company_import_id_idx on import_errors(company_id, import_id);
create index if not exists telegram_connection_codes_company_id_idx on telegram_connection_codes(company_id);
create index if not exists telegram_connections_chat_id_idx on telegram_connections(telegram_chat_id);
create index if not exists telegram_product_drafts_company_chat_idx on telegram_product_drafts(company_id, telegram_chat_id);

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'users', 'companies', 'profiles', 'categories', 'products', 'product_media',
    'custom_fields', 'product_custom_values', 'api_keys', 'imports',
    'import_errors', 'telegram_connections', 'telegram_product_drafts'
  ]
  loop
    execute format('drop trigger if exists %I_set_updated_at on %I', table_name, table_name);
    execute format(
      'create trigger %I_set_updated_at before update on %I for each row execute function set_updated_at()',
      table_name,
      table_name
    );
  end loop;
end;
$$;
