-- «Процент от своих продаж» in a salary scheme: a percent of what the employee sold — till receipts
-- under their login and online orders where they are the manager — counted in the month the goods
-- were handed; goods brought back lower it in the month of the return.
--   amount — of the sum of the sales (after discounts, without delivery);
--   margin — of the sales minus their purchase cost.

alter table salary_schemes add column sales_percent numeric(5, 2) check (sales_percent > 0 and sales_percent <= 100);
alter table salary_schemes add column sales_base text check (sales_base in ('amount', 'margin'));
alter table salary_schemes add constraint salary_schemes_sales_parts check ((sales_percent is null) = (sales_base is null));

-- Own sales of a seller by the month the goods left: orders by manager.
create index orders_manager_idx on orders(company_id, manager_id) where manager_id is not null;
