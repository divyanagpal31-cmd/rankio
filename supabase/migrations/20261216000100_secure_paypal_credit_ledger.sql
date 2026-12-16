begin;

-- Each purchase retains its own subscription and transaction. The row lock
-- makes retries of the same PayPal order safe.
create or replace function public.record_verified_paypal_purchase(
  p_user_id uuid, p_order_id text, p_capture_id text, p_payer_id text,
  p_plan text, p_amount numeric, p_currency text, p_payload jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.payment_transactions%rowtype;
  s public.subscriptions%rowtype;
  quota integer;
  plan_name_value text;
begin
  if p_plan = 'starter' then quota := 1; plan_name_value := 'AI Visibility Report';
  elsif p_plan = 'growth' then quota := 5; plan_name_value := 'Team Pack';
  else raise exception 'Unknown plan'; end if;
  if p_capture_id is null or p_capture_id = '' or p_amount is null or p_currency is null then
    raise exception 'Verified capture required';
  end if;
  select * into t from public.payment_transactions
    where provider = 'paypal' and provider_order_id = p_order_id for update;
  if not found or t.user_id is distinct from p_user_id or t.plan_slug is distinct from p_plan or
     t.amount is distinct from p_amount or upper(t.currency) is distinct from upper(p_currency) then
    raise exception 'Order does not match the recorded purchase';
  end if;
  if t.subscription_id is not null then
    select * into s from public.subscriptions where id = t.subscription_id;
    if not found then raise exception 'Purchase subscription missing'; end if;
    return to_jsonb(s);
  end if;
  -- Older checkout versions could insert a subscription before the audit row.
  select * into s from public.subscriptions
    where payment_order_id = p_order_id and payment_provider = 'paypal'
    limit 1 for update;
  if found then
    if s.user_id is distinct from p_user_id then raise exception 'Order belongs to another account'; end if;
    update public.payment_transactions set subscription_id = s.id,
      provider_capture_id = p_capture_id, provider_payer_id = p_payer_id,
      status = 'COMPLETED', raw_payload = p_payload, updated_at = now() where id = t.id;
    update public.subscriptions set latest_payment_transaction_id = t.id where id = s.id;
    return to_jsonb(s);
  end if;
  insert into public.subscriptions (
    user_id, plan_name, plan, plan_slug, report_quota, reports_used,
    lifetime_access, status, payment_provider, payment_customer_id,
    payment_order_id, start_date, end_date, current_period_end, latest_payment_transaction_id
  ) values (
    p_user_id, plan_name_value, plan_name_value, p_plan, quota, 0,
    false, 'active', 'paypal', p_payer_id, p_order_id, now(), null, null, t.id
  ) returning * into s;
  update public.payment_transactions set subscription_id = s.id,
    provider_capture_id = p_capture_id, provider_payer_id = p_payer_id,
    status = 'COMPLETED', raw_payload = p_payload, updated_at = now()
    where id = t.id;
  return to_jsonb(s);
end;
$$;
revoke all on function public.record_verified_paypal_purchase(uuid,text,text,text,text,numeric,text,jsonb) from public, anon, authenticated;
grant execute on function public.record_verified_paypal_purchase(uuid,text,text,text,text,numeric,text,jsonb) to service_role;

-- A full refund removes only the unused entitlement from its own purchase.
-- Previously generated reports remain accessible. Partial refunds need review.
create or replace function public.record_paypal_refund(p_capture_id text, p_status text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.payment_transactions%rowtype;
begin
  if p_status not in ('REFUNDED','PARTIALLY_REFUNDED') then raise exception 'Invalid refund status'; end if;
  select * into t from public.payment_transactions
    where provider = 'paypal' and provider_capture_id = p_capture_id for update;
  if not found then raise exception 'Capture not recorded'; end if;
  if t.status = 'REFUNDED' then return; end if;
  update public.payment_transactions set status = p_status, updated_at = now() where id = t.id;
  if p_status = 'REFUNDED' and t.subscription_id is not null then
    update public.subscriptions set status = 'canceled', updated_at = now() where id = t.subscription_id;
  end if;
end;
$$;
revoke all on function public.record_paypal_refund(text,text) from public, anon, authenticated;
grant execute on function public.record_paypal_refund(text,text) to service_role;

-- Consume from a purchase with remaining credit. Existing purchases stay
-- active and retain their original quota and audit references.
create or replace function public.apply_rankio_report_credit(p_user_id uuid, p_report_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.subscriptions%rowtype;
  r public.reports%rowtype;
  inserted integer;
begin
  if p_user_id is null or p_report_id is null or
     (coalesce(auth.role(), '') <> 'service_role' and auth.uid() is distinct from p_user_id) then
    return jsonb_build_object('status','invalid_report');
  end if;
  select r0.* into r from public.reports r0 join public.websites w on w.id = r0.website_id
    where r0.id = p_report_id and w.user_id = p_user_id for update of r0;
  if not found then return jsonb_build_object('status','invalid_report'); end if;
  if exists (select 1 from public.report_unlocks where user_id = p_user_id and report_id = p_report_id) then
    update public.reports set report_level = 'full', generated_by = 'authenticated' where id = p_report_id;
    return jsonb_build_object('status','success','already_unlocked',true,'charged',false);
  end if;
  select * into s from public.subscriptions
    where user_id = p_user_id and status in ('active','trialing')
      and (lifetime_access or current_period_end is null or current_period_end >= now())
      and (lifetime_access or coalesce(report_quota,0) > coalesce(reports_used,0))
    order by coalesce(lifetime_access,false) desc, updated_at asc nulls last, id
    limit 1 for update;
  if not found then return jsonb_build_object('status','needs_subscription'); end if;
  insert into public.report_unlocks(user_id,report_id,subscription_id,payment_transaction_id,
    plan_slug,credit_used,unlock_reason,is_cached)
    values(p_user_id,p_report_id,s.id,s.latest_payment_transaction_id,s.plan_slug,
      not coalesce(s.lifetime_access,false),
      case when s.lifetime_access then 'lifetime_access' else 'credit_consumed' end,
      coalesce(r.is_cached,false))
    on conflict(user_id,report_id) do nothing;
  get diagnostics inserted = row_count;
  if inserted > 0 and not coalesce(s.lifetime_access,false) then
    update public.subscriptions set reports_used = coalesce(reports_used,0)+1, updated_at = now() where id = s.id;
  end if;
  update public.reports set report_level = 'full', generated_by = 'authenticated' where id = p_report_id;
  return jsonb_build_object('status','success','already_unlocked',inserted = 0,
    'charged',inserted > 0 and not coalesce(s.lifetime_access,false));
end;
$$;
revoke all on function public.apply_rankio_report_credit(uuid,uuid) from public, anon;
grant execute on function public.apply_rankio_report_credit(uuid,uuid) to authenticated, service_role;

create or replace function public.finalize_paid_report_unlock(p_user_id uuid, p_report_id uuid)
returns boolean language sql security definer set search_path = public, pg_temp as $$
  select coalesce(public.apply_rankio_report_credit(p_user_id,p_report_id)->>'status' = 'success', false);
$$;
create or replace function public.unlock_report_with_credit(p_report_id uuid)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select public.apply_rankio_report_credit(auth.uid(),p_report_id);
$$;
revoke all on function public.finalize_paid_report_unlock(uuid,uuid) from public, anon;
revoke all on function public.unlock_report_with_credit(uuid) from public, anon;
grant execute on function public.finalize_paid_report_unlock(uuid,uuid) to authenticated, service_role;
grant execute on function public.unlock_report_with_credit(uuid) to authenticated;

commit;
