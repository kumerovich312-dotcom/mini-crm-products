-- A document written by a sale (a till receipt or an online order) — «Продажа», «Возврат от покупателя»
-- and «Оприходование» of goods sold beyond the books — is never cancelled: the order stays handed and
-- paid, so its goods come back only by a return in the order; the stock is put right by a count.

alter table stock_documents add constraint stock_documents_order_not_cancelled
  check (order_id is null or status <> 'cancelled');
