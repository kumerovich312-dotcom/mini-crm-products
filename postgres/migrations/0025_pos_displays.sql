-- The customer display: a small second screen next to the till that shows the buyer the receipt, the total
-- and, for a cashless payment, the shop's QR. What it shows is set per point: tills of one point take
-- money to the same account, so they share the QR.

create table pos_displays (
  company_id uuid not null references companies(id) on delete cascade,
  warehouse_id uuid not null,
  -- The payment QR as a picture (from the bank's app): a path in the media folder of the company.
  qr_path text check (qr_path is null or char_length(qr_path) between 1 and 300),
  -- Who gets the money: shown under the QR so the buyer can check the name in the bank's app.
  payee text check (payee is null or (char_length(payee) between 1 and 80 and payee = btrim(payee))),
  -- A line for the screen while nobody is buying: an offer, opening hours.
  note text check (note is null or (char_length(note) between 1 and 120 and note = btrim(note))),
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (company_id, warehouse_id),
  constraint pos_displays_warehouse_fk foreign key (company_id, warehouse_id) references warehouses(company_id, id)
);

create trigger pos_displays_set_updated_at
  before update on pos_displays
  for each row execute function set_updated_at();
