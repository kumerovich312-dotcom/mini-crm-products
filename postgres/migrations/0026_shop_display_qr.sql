-- One payment QR for the whole shop. Cashless money is one balance of the company, whatever the point,
-- so the customer display is set up with a single picture: no row per point, no payee line, no idle line.

-- Keep one row per company: the one with a QR, the newest.
delete from pos_displays d
where exists (
  select 1
  from pos_displays o
  where o.company_id = d.company_id
    and o.warehouse_id <> d.warehouse_id
    and ((o.qr_path is not null)::int, o.updated_at, o.warehouse_id) > ((d.qr_path is not null)::int, d.updated_at, d.warehouse_id)
);

alter table pos_displays drop constraint pos_displays_pkey;
alter table pos_displays drop constraint pos_displays_warehouse_fk;
alter table pos_displays drop column warehouse_id, drop column payee, drop column note;
alter table pos_displays add primary key (company_id);
