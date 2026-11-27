-- 첫체험권 종류별 보유 (2026-11-27)
-- 실행: node scripts/run-sql.mjs docs/sql/2026-11-27-trial-multi.sql
-- 같은 종류(package_code)는 고객당 유효 1개, 다른 종류는 각각 보유 가능 (예: 2회권 + 4회권)

drop index if exists sh_shop_trial_packages_active_uq;
create unique index if not exists sh_shop_trial_packages_active_code_uq
  on sh_shop_trial_packages(customer_id, package_code) where status = 'active';

create or replace function sh_shop_trial_register(
  p_customer_id bigint, p_code text, p_price integer, p_basic integer, p_special integer,
  p_months integer, p_use_prepaid boolean, p_other_method text, p_memo text, p_pay_now boolean default true
) returns json language plpgsql set search_path = public as $$
declare
  v_pay sh_shop_payments;
  v_pkg sh_shop_trial_packages;
begin
  if p_price is null or p_price < 0 then raise exception 'INVALID_AMOUNT'; end if;
  perform 1 from sh_shop_customers where id = p_customer_id for update;
  if not found then raise exception 'CUSTOMER_NOT_FOUND'; end if;
  if exists (select 1 from sh_shop_trial_packages where customer_id = p_customer_id and package_code = p_code and status = 'active') then
    raise exception 'ALREADY_REGISTERED';
  end if;
  if p_pay_now then
    select * into v_pay from sh_shop_pay(p_customer_id, null, p_price, p_use_prepaid, p_other_method, p_memo);
  end if;
  insert into sh_shop_trial_packages (customer_id, package_code, basic_total, special_total, price, payment_id, expires_on)
  values (p_customer_id, p_code, p_basic, p_special, p_price, v_pay.id,
          ((now() at time zone 'Asia/Seoul')::date + make_interval(months => p_months))::date)
  returning * into v_pkg;
  return json_build_object('package', row_to_json(v_pkg), 'payment', case when v_pay.id is null then null else row_to_json(v_pay) end);
end $$;

revoke all on function sh_shop_trial_register(bigint, text, integer, integer, integer, integer, boolean, text, text, boolean) from public, anon, authenticated;
grant execute on function sh_shop_trial_register(bigint, text, integer, integer, integer, integer, boolean, text, text, boolean) to service_role;
