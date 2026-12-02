-- 015: when a mail that could not be sent may be tried again (plan 2026-12-02, Task 2).
alter table outbox add column retry_after timestamptz;
