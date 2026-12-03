-- Background work in PostgreSQL, no other queue: AI texts for many products now, Telegram messages
-- and BotFactory calls next. The web server's worker takes a ready job with `for update skip locked`,
-- so two servers never take the same one; a failed job is tried again later, up to max_attempts.

create table jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  kind text not null check (kind ~ '^[a-z][a-z0-9_.]*$' and length(kind) <= 60),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  -- queued → running → done | failed (or queued again for the next try); queued → cancelled.
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  run_at timestamptz not null default now(),
  -- A running job's lease: past it the job is taken again (the server stopped mid-way).
  locked_until timestamptz,
  -- One job per key, e.g. one 9:00 digest a day however many servers ask for it.
  dedupe_key text check (length(dedupe_key) <= 200),
  -- Jobs started together, e.g. one «Описания с ИИ» run.
  group_id uuid,
  -- What the job did, for the screens: {"outcome": "written"} or {"outcome": "skipped", "reason": "…"}.
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),
  last_error text check (length(last_error) <= 1000),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint jobs_lease check ((status = 'running') = (locked_until is not null)),
  constraint jobs_finished check ((status in ('done', 'failed', 'cancelled')) = (finished_at is not null))
);

create unique index jobs_dedupe_idx on jobs(company_id, kind, dedupe_key) where dedupe_key is not null;
create index jobs_ready_idx on jobs(run_at) where status = 'queued';
create index jobs_lease_idx on jobs(locked_until) where status = 'running';
create index jobs_group_idx on jobs(company_id, group_id) where group_id is not null;
create index jobs_finished_idx on jobs(finished_at) where finished_at is not null;

-- «Описания с ИИ» for many products: one row per start. Its products are jobs of the run (group_id).
create table ai_description_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  started_by uuid references users(id) on delete set null,
  -- Who started it, as the action log shows them: the texts are logged in their name.
  started_by_name text not null check (length(started_by_name) between 1 and 200),
  parts text[] not null check (cardinality(parts) between 1 and 3 and parts <@ array['short', 'description', 'keywords']),
  -- Write only the parts a product does not have yet.
  only_empty boolean not null,
  tone text not null check (tone in ('warm', 'selling', 'plain')),
  -- Products queued; the ones left out at the start are in `skipped`.
  total integer not null check (total > 0),
  skipped jsonb not null default '[]'::jsonb check (jsonb_typeof(skipped) = 'array'),
  status text not null default 'running' check (status in ('running', 'stopped', 'finished')),
  -- Why the run stopped by itself, e.g. the OpenAI key does not work.
  stop_reason text check (length(stop_reason) <= 300),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint ai_description_runs_finished check ((status = 'running') = (finished_at is null))
);

-- One run at a time in a company: a second start waits for the first or stops it.
create unique index ai_description_runs_one_running on ai_description_runs(company_id) where status = 'running';
create index ai_description_runs_company_idx on ai_description_runs(company_id, created_at desc);

-- «✦ ИИ · проверить»: the texts were written by the AI and nobody has checked them yet.
-- Saving the card or «Проверено» clears it.
alter table products add column ai_unchecked_at timestamptz;
create index products_ai_unchecked_idx on products(company_id) where ai_unchecked_at is not null;
