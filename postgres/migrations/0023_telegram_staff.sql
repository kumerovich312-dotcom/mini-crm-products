-- The staff Telegram bot (apps/telegram-bot) on the new model: a chat is tied to an employee, and the
-- bot works with the rights of that employee's login. The first bot's company-level connection
-- (one chat per company, its own product drafts) goes away: no chat was connected.

drop table if exists telegram_product_drafts;
drop table if exists telegram_connections;
drop table if exists telegram_connection_codes;

-- «Подключить Telegram» in the employee card: a one-time link for 48 hours. Only its hash is kept.
create table telegram_link_codes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  employee_id uuid not null references employees(id) on delete cascade,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  -- A newer link replaces the older one.
  revoked_at timestamptz,
  constraint telegram_link_codes_once check (used_at is null or revoked_at is null)
);
create index telegram_link_codes_employee_idx on telegram_link_codes(company_id, employee_id);

-- A connected chat and what to send to it. The rights are the employee's login's: closed access or
-- dismissal stops the bot for this chat at once.
create table telegram_links (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  employee_id uuid not null references employees(id) on delete cascade,
  -- One chat — one employee; the same person connecting again moves the link to the new chat.
  chat_id bigint not null unique,
  telegram_user_id bigint not null,
  username text check (length(username) <= 64),
  first_name text check (length(first_name) <= 128),
  notify_low_stock boolean not null default false,
  notify_orders boolean not null default false,
  notify_cash_shortage boolean not null default false,
  notify_day_summary boolean not null default false,
  linked_at timestamptz not null default now(),
  unique (company_id, employee_id)
);

-- What the bot changed, by Telegram update: an update Telegram sends again (the answer was late) gets
-- the first answer instead of a second product or a second posting.
create table telegram_requests (
  update_id bigint not null,
  op text not null check (length(op) <= 40),
  company_id uuid not null references companies(id) on delete cascade,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (update_id, op)
);
create index telegram_requests_created_idx on telegram_requests(created_at);
