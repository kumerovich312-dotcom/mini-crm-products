-- The till takes only two kinds of payment: «Наличные» and «Безналичная оплата».
-- The second one is a payment method of its own in every company (marked for_till): card, MKassa,
-- transfers at the till all go to the cashless place under this one name. The other methods stay
-- for the CRM. The till's method cannot be hidden, moved to another place or made income-only:
-- refunds of till sales go back through it.

alter table payment_methods add column for_till boolean not null default false;

create unique index payment_methods_for_till_key on payment_methods(company_id) where for_till;

alter table payment_methods add constraint payment_methods_for_till_fixed
  check (not for_till or (place = 'cashless' and hidden_at is null and not income_only));

create or replace function payment_methods_seed_till(p_company uuid)
returns void
language plpgsql
as $$
begin
  if exists (select 1 from payment_methods where company_id = p_company and for_till) then
    return;
  end if;
  -- A method the company already called so becomes the till's.
  update payment_methods
  set for_till = true, hidden_at = null, income_only = false
  where id = (
    select id from payment_methods
    where company_id = p_company and lower(name) = 'безналичная оплата' and place = 'cashless'
    order by created_at limit 1
  );
  if found then
    return;
  end if;
  insert into payment_methods (company_id, name, place, income_only, sort_order, for_till)
  values (p_company, 'Безналичная оплата', 'cashless', false, 2, true)
  on conflict do nothing;
end;
$$;

create or replace function payment_methods_till_after_insert()
returns trigger
language plpgsql
as $$
begin
  perform payment_methods_seed_till(new.id);
  return new;
end;
$$;

-- Triggers run by name: «zz_» comes after companies_money_defaults, so the other methods exist by then.
create trigger zz_companies_till_cashless
  after insert on companies
  for each row execute function payment_methods_till_after_insert();

select payment_methods_seed_till(id) from companies;
