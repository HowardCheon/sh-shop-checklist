-- 첫체험권 업그레이드 (2회 → 4회) (2026-12-05)
-- 실행: node scripts/run-sql.mjs docs/sql/2026-12-05-trial-upgrade.sql
-- 같은 패키지를 상위 구성으로 바꾸고, 차액은 업그레이드 당일 별도 결제(첫체험 매출). 사용 기록은 그대로.
-- 유효기간은 업그레이드한 날 기준 새 개월 수.

create table if not exists sh_shop_trial_upgrades (
  id bigint generated always as identity primary key,
  package_id bigint not null references sh_shop_trial_packages(id) on delete cascade,
  from_code text not null,
  to_code text not null,
  from_basic_total integer not null,
  from_special_total integer not null,
  from_price integer not null,
  from_expires_on date not null,
  to_price integer not null,
  payment_id bigint references sh_shop_payments(id) on delete set null,
  status text not null default 'active' check (status in ('active', 'cancelled')),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz
);
create index if not exists sh_shop_trial_upgrades_package_idx on sh_shop_trial_upgrades(package_id);
create index if not exists sh_shop_trial_upgrades_payment_idx on sh_shop_trial_upgrades(payment_id);
alter table sh_shop_trial_upgrades enable row level security;

-- 업그레이드 — 결제된 패키지면 차액(p_price - 현재 금액)을 즉시 결제, 미결제 패키지면 금액만 바뀜(나중에 전체 결제)
create or replace function sh_shop_trial_upgrade(
  p_package_id bigint, p_to_code text, p_basic integer, p_special integer, p_months integer,
  p_price integer, p_use_prepaid boolean, p_other_method text, p_memo text
) returns json language plpgsql set search_path = public as $$
declare
  v_pkg sh_shop_trial_packages;
  v_old sh_shop_trial_packages;
  v_pay sh_shop_payments;
  v_up sh_shop_trial_upgrades;
  v_diff integer := 0;
begin
  if p_price is null or p_price < 0 then raise exception 'INVALID_AMOUNT'; end if;
  select * into v_pkg from sh_shop_trial_packages where id = p_package_id for update;
  if not found then raise exception 'PACKAGE_NOT_FOUND'; end if;
  if v_pkg.status <> 'active' then raise exception 'PACKAGE_CANCELLED'; end if;
  if v_pkg.package_code = p_to_code or p_basic < v_pkg.basic_used or p_special < v_pkg.special_used
     or p_basic + p_special <= v_pkg.basic_total + v_pkg.special_total then
    raise exception 'INVALID_UPGRADE';
  end if;
  if exists (select 1 from sh_shop_trial_packages where customer_id = v_pkg.customer_id and package_code = p_to_code and status = 'active') then
    raise exception 'ALREADY_REGISTERED';
  end if;
  v_old := v_pkg;
  if exists (select 1 from sh_shop_payments where id = v_pkg.payment_id and status = 'paid') then
    v_diff := p_price - v_pkg.price;
    if v_diff < 0 then raise exception 'INVALID_AMOUNT'; end if;
    if v_diff > 0 then
      select * into v_pay from sh_shop_pay(v_pkg.customer_id, null, v_diff, p_use_prepaid, p_other_method, p_memo);
    end if;
  end if;
  update sh_shop_trial_packages
     set package_code = p_to_code, basic_total = p_basic, special_total = p_special, price = p_price,
         expires_on = ((now() at time zone 'Asia/Seoul')::date + make_interval(months => p_months))::date
   where id = v_pkg.id
  returning * into v_pkg;
  insert into sh_shop_trial_upgrades (package_id, from_code, to_code, from_basic_total, from_special_total, from_price, from_expires_on, to_price, payment_id)
  values (v_pkg.id, v_old.package_code, p_to_code, v_old.basic_total, v_old.special_total, v_old.price, v_old.expires_on, p_price, v_pay.id)
  returning * into v_up;
  if v_pay.id is not null then perform sh_shop_referral_sync(v_pay.id); end if;
  return json_build_object('package', row_to_json(v_pkg), 'upgrade', row_to_json(v_up),
                           'payment', case when v_pay.id is null then null else row_to_json(v_pay) end);
end $$;

-- 업그레이드 취소 — 가장 최근 업그레이드만, 사용 횟수가 이전 구성 안일 때만. 차액 결제도 취소
create or replace function sh_shop_trial_upgrade_cancel(p_upgrade_id bigint)
returns json language plpgsql set search_path = public as $$
declare
  v_up sh_shop_trial_upgrades;
  v_pkg sh_shop_trial_packages;
  v_pay sh_shop_payments;
begin
  select * into v_up from sh_shop_trial_upgrades where id = p_upgrade_id;
  if not found then raise exception 'UPGRADE_NOT_FOUND'; end if;
  select * into v_pkg from sh_shop_trial_packages where id = v_up.package_id for update;
  select * into v_up from sh_shop_trial_upgrades where id = p_upgrade_id for update;
  if v_up.status <> 'active' then raise exception 'ALREADY_CANCELLED'; end if;
  if v_pkg.status <> 'active' then raise exception 'PACKAGE_CANCELLED'; end if;
  if exists (select 1 from sh_shop_trial_upgrades where package_id = v_pkg.id and status = 'active' and id > v_up.id) then
    raise exception 'UPGRADE_NOT_LATEST';
  end if;
  if v_pkg.basic_used > v_up.from_basic_total or v_pkg.special_used > v_up.from_special_total then
    raise exception 'UPGRADE_USED';
  end if;
  update sh_shop_trial_upgrades set status = 'cancelled', cancelled_at = now() where id = v_up.id returning * into v_up;
  update sh_shop_trial_packages
     set package_code = v_up.from_code, basic_total = v_up.from_basic_total, special_total = v_up.from_special_total,
         price = v_up.from_price, expires_on = v_up.from_expires_on
   where id = v_pkg.id
  returning * into v_pkg;
  if exists (select 1 from sh_shop_payments where id = v_up.payment_id and status = 'paid') then
    select * into v_pay from sh_shop_payment_void(v_up.payment_id);
  end if;
  return json_build_object('package', row_to_json(v_pkg), 'upgrade', row_to_json(v_up),
                           'payment', case when v_pay.id is null then null else row_to_json(v_pay) end);
end $$;

-- 결제 취소 보호 — 유효 업그레이드 차액 결제도 첫체험 결제
create or replace function sh_shop_payment_void(p_payment_id bigint)
returns sh_shop_payments language plpgsql set search_path = public as $$
declare
  p sh_shop_payments;
  c sh_shop_customers;
  v_bonus integer;
begin
  select * into p from sh_shop_payments where id = p_payment_id for update;
  if not found then raise exception 'PAYMENT_NOT_FOUND'; end if;
  if p.status <> 'paid' then raise exception 'ALREADY_VOIDED'; end if;
  if exists (select 1 from sh_shop_trial_packages where payment_id = p.id and status = 'active')
     or exists (select 1 from sh_shop_trial_upgrades u join sh_shop_trial_packages t on t.id = u.package_id
                 where u.payment_id = p.id and u.status = 'active' and t.status = 'active') then
    raise exception 'TRIAL_PAYMENT';
  end if;

  update sh_shop_payments set status = 'voided', voided_at = now() where id = p.id returning * into p;

  if p.prepaid_cash_used + p.prepaid_bonus_used > 0 and p.customer_id is not null then
    select * into c from sh_shop_customers where id = p.customer_id for update;
    v_bonus := case
      when exists (select 1 from sh_shop_prepaid_ledger l
                    where l.customer_id = p.customer_id and l.type = 'refund' and l.created_at > p.created_at)
      then 0 else p.prepaid_bonus_used end;
    update sh_shop_customers
       set prepaid_cash = prepaid_cash + p.prepaid_cash_used, prepaid_bonus = prepaid_bonus + v_bonus, updated_at = now()
     where id = p.customer_id
    returning * into c;
    insert into sh_shop_prepaid_ledger (customer_id, type, cash_amount, bonus_amount, cash_balance_after, bonus_balance_after, memo, payment_id)
    values (c.id, 'use_cancel', p.prepaid_cash_used, v_bonus, c.prepaid_cash, c.prepaid_bonus,
            case when v_bonus < p.prepaid_bonus_used then '결제 취소 (환불 이후라 보너스 미복원)' else '결제 취소' end, p.id);
  end if;
  return p;
end $$;

-- 등록 취소 — 업그레이드 차액 결제도 함께 취소
create or replace function sh_shop_trial_cancel(p_package_id bigint)
returns json language plpgsql set search_path = public as $$
declare
  v_pkg sh_shop_trial_packages;
  v_pay sh_shop_payments;
  v_up sh_shop_trial_upgrades;
begin
  select * into v_pkg from sh_shop_trial_packages where id = p_package_id for update;
  if not found then raise exception 'PACKAGE_NOT_FOUND'; end if;
  if v_pkg.status <> 'active' then raise exception 'ALREADY_CANCELLED'; end if;
  if exists (select 1 from sh_shop_trial_uses where package_id = v_pkg.id and status = 'used') then
    raise exception 'HAS_USES';
  end if;
  update sh_shop_trial_packages set status = 'cancelled', cancelled_at = now() where id = v_pkg.id returning * into v_pkg;
  for v_up in select * from sh_shop_trial_upgrades where package_id = v_pkg.id and status = 'active' order by id desc loop
    update sh_shop_trial_upgrades set status = 'cancelled', cancelled_at = now() where id = v_up.id;
    if exists (select 1 from sh_shop_payments where id = v_up.payment_id and status = 'paid') then
      perform sh_shop_payment_void(v_up.payment_id);
    end if;
  end loop;
  if exists (select 1 from sh_shop_payments where id = v_pkg.payment_id and status = 'paid') then
    select * into v_pay from sh_shop_payment_void(v_pkg.payment_id);
  end if;
  return json_build_object('package', row_to_json(v_pkg), 'payment', case when v_pay.id is null then null else row_to_json(v_pay) end);
end $$;

-- 결제 취소(미결제로)·금액 수정 — 업그레이드 차액 결제가 있으면 막음 (업그레이드 먼저 취소)
create or replace function sh_shop_trial_unpay(p_package_id bigint)
returns json language plpgsql set search_path = public as $$
declare v_pkg sh_shop_trial_packages; v_pay sh_shop_payments; v_payment_id bigint;
begin
  select * into v_pkg from sh_shop_trial_packages where id = p_package_id for update;
  if not found then raise exception 'PACKAGE_NOT_FOUND'; end if;
  if v_pkg.status <> 'active' then raise exception 'PACKAGE_CANCELLED'; end if;
  if exists (select 1 from sh_shop_trial_upgrades u join sh_shop_payments x on x.id = u.payment_id
              where u.package_id = v_pkg.id and u.status = 'active' and x.status = 'paid') then
    raise exception 'HAS_UPGRADE';
  end if;
  v_payment_id := v_pkg.payment_id;
  if v_payment_id is null or not exists (select 1 from sh_shop_payments where id = v_payment_id and status = 'paid') then
    raise exception 'NOT_PAID';
  end if;
  update sh_shop_trial_packages set payment_id = null where id = v_pkg.id returning * into v_pkg;
  select * into v_pay from sh_shop_payment_void(v_payment_id);
  return json_build_object('package', row_to_json(v_pkg), 'payment', row_to_json(v_pay));
end $$;

create or replace function sh_shop_trial_price(p_package_id bigint, p_price integer, p_other_method text)
returns json language plpgsql set search_path = public as $$
declare v_pkg sh_shop_trial_packages; v_pay sh_shop_payments;
begin
  if p_price is null or p_price < 0 then raise exception 'INVALID_AMOUNT'; end if;
  select * into v_pkg from sh_shop_trial_packages where id = p_package_id for update;
  if not found then raise exception 'PACKAGE_NOT_FOUND'; end if;
  if v_pkg.status <> 'active' then raise exception 'PACKAGE_CANCELLED'; end if;
  if exists (select 1 from sh_shop_trial_upgrades u join sh_shop_payments x on x.id = u.payment_id
              where u.package_id = v_pkg.id and u.status = 'active' and x.status = 'paid') then
    raise exception 'HAS_UPGRADE';
  end if;
  if exists (select 1 from sh_shop_payments where id = v_pkg.payment_id and status = 'paid') then
    select * into v_pay from sh_shop_payment_adjust(v_pkg.payment_id, p_price, p_other_method);
  end if;
  update sh_shop_trial_packages set price = p_price where id = v_pkg.id returning * into v_pkg;
  return json_build_object('package', row_to_json(v_pkg), 'payment', case when v_pay.id is null then null else row_to_json(v_pay) end);
end $$;

-- 소개 보너스 관리일 — 업그레이드 차액 결제도 결제일 기준
create or replace function sh_shop_referral_service_date(p_payment_id bigint)
returns date language sql stable set search_path = public as $$
  select case
    when x.reservation_id is not null then (select (r.start_at at time zone 'Asia/Seoul')::date from sh_shop_reservations r where r.id = x.reservation_id)
    when exists (select 1 from sh_shop_trial_packages t where t.payment_id = x.id)
      or exists (select 1 from sh_shop_trial_upgrades u where u.payment_id = x.id) then (x.created_at at time zone 'Asia/Seoul')::date
  end
  from sh_shop_payments x where x.id = p_payment_id
$$;

revoke all on function sh_shop_trial_upgrade(bigint, text, integer, integer, integer, integer, boolean, text, text) from public, anon, authenticated;
revoke all on function sh_shop_trial_upgrade_cancel(bigint) from public, anon, authenticated;
grant execute on function sh_shop_trial_upgrade(bigint, text, integer, integer, integer, integer, boolean, text, text) to service_role;
grant execute on function sh_shop_trial_upgrade_cancel(bigint) to service_role;
