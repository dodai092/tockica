-- 014: the payment page of an order, so it can be closed when the buyer starts the same purchase again.
alter table orders add column provider_session text;
