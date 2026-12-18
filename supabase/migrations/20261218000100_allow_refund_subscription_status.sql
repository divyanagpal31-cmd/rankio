begin;

-- Existing projects may use either spelling. Keep both valid so refund
-- processing can use the status already written by the credit ledger.
alter table public.subscriptions
  drop constraint if exists subscriptions_status_check;

alter table public.subscriptions
  add constraint subscriptions_status_check
  check (status is null or status in (
    'pending', 'active', 'past_due', 'canceled', 'cancelled', 'expired', 'trialing'
  ));

commit;
