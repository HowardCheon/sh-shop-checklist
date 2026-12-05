/* 첫체험 패키지 — 등록·사용·취소는 DB 함수(트랜잭션 + 행 잠금), 고객 이력 기록 */
import { supabase } from '@/lib/supabase'
import { recordCustomerHistory } from '@/lib/booking/admin'
import { TRIAL_PACKAGES, TRIAL_UPGRADES, kstToday, pickTrialPackage, trialBadgeMany, trialCodes, trialCodeLabel, type TrialCode, type TrialKind, type TrialPackageRow, type TrialUpgradeRow, type TrialUseRow } from '@/lib/booking/trial'
import { PaymentError, describePayment, rpc, type Payment, type PaymentMethod } from '@/lib/payments'

const pkgLabel = (p: TrialPackageRow) => trialCodeLabel(p.package_code)
const useLabel = (u: TrialUseRow) => (u.kind === 'basic' ? '베이직' : `스페셜 - ${u.care_name}`)
const remain = (p: TrialPackageRow) => `남은 베이직 ${p.basic_total - p.basic_used} · 스페셜 ${p.special_total - p.special_used}`

/** 등록 — payLater 면 결제 없이 패키지만 (미결제, 나중에 payTrial) */
export async function registerTrial(customerId: number, code: TrialCode, usePrepaid: boolean, otherMethod: PaymentMethod | null, price?: number, payLater = false) {
  const def = { ...TRIAL_PACKAGES[code], ...(price !== undefined ? { price } : {}) }
  const result = await rpc<{ package: TrialPackageRow; payment: Payment | null }>('sh_shop_trial_register', {
    p_customer_id: customerId, p_code: code, p_price: def.price, p_basic: def.basic, p_special: def.special,
    p_months: def.months, p_use_prepaid: usePrepaid, p_other_method: otherMethod, p_memo: `${def.label} 패키지`, p_pay_now: !payLater,
  })
  await recordCustomerHistory(customerId, {
    action: 'trial_registered',
    description: `${def.label} 등록 · ${result.payment ? describePayment(result.payment) : `${def.price.toLocaleString()}원 미결제`} · ${result.package.expires_on}까지`,
    new_value: result,
  })
  return result
}

/** 여러 종류 한 번에 등록 — 종류마다 별도 패키지(각자 기간·결제). 중간에 실패하면 앞서 등록한 것 취소.
    price 지정은 1종류일 때만 */
export async function registerTrials(customerId: number, codes: unknown, usePrepaid: boolean, otherMethod: PaymentMethod | null, price?: number, payLater = false) {
  const list = trialCodes(codes)
  if (price !== undefined && list.length > 1) throw new PaymentError(400, '여러 패키지를 함께 등록할 때는 금액을 바꿀 수 없습니다')
  const done: Awaited<ReturnType<typeof registerTrial>>[] = []
  try {
    for (const code of list) done.push(await registerTrial(customerId, code, usePrepaid, otherMethod, price, payLater))
  } catch (e) {
    for (const r of done.reverse()) await cancelTrial(r.package.id).catch(err => console.error('첫체험 등록 롤백 실패', err))
    throw e
  }
  return { packages: done.map(r => r.package), payments: done.map(r => r.payment).filter((p): p is Payment => !!p) }
}

/** 미결제 첫체험권 결제 (예약과 연결하지 않음 — 가계부 '첫체험' 매출) */
export async function payTrial(packageId: number, usePrepaid: boolean, otherMethod: PaymentMethod | null) {
  const { data: pkg } = await supabase.from('sh_shop_trial_packages').select('package_code').eq('id', packageId).maybeSingle()
  const label = pkg ? trialCodeLabel(pkg.package_code) : '첫체험'
  const result = await rpc<{ package: TrialPackageRow; payment: Payment }>('sh_shop_trial_pay', {
    p_package_id: packageId, p_use_prepaid: usePrepaid, p_other_method: otherMethod, p_memo: `${label} 패키지`,
  })
  await recordCustomerHistory(result.package.customer_id, {
    action: 'trial_paid',
    description: `${pkgLabel(result.package)} 결제 · ${describePayment(result.payment)}`,
    new_value: result,
  })
  return result
}

/** 첫체험권 결제 취소 → 미결제로 (등록·사용 내역은 유지) */
export async function unpayTrial(packageId: number) {
  const result = await rpc<{ package: TrialPackageRow; payment: Payment }>('sh_shop_trial_unpay', { p_package_id: packageId })
  await recordCustomerHistory(result.package.customer_id, {
    action: 'trial_unpaid',
    description: `${pkgLabel(result.package)} 결제 취소 (미결제로) — ${describePayment(result.payment)}`,
    old_value: result,
  })
  return result
}

export async function useTrial(packageId: number, kind: TrialKind, careName: string | null, memo: string | null, reservationId: number | null = null) {
  const result = await rpc<{ use: TrialUseRow; package: TrialPackageRow }>('sh_shop_trial_use', {
    p_package_id: packageId, p_kind: kind, p_care_name: careName, p_memo: memo, p_reservation_id: reservationId,
  })
  await recordCustomerHistory(result.package.customer_id, {
    action: 'trial_used',
    reservation_id: reservationId,
    description: `${pkgLabel(result.package)} ${useLabel(result.use)} 사용${reservationId ? ' (시술 완료)' : ''} (${remain(result.package)})${memo ? ` · ${memo}` : ''}`,
    new_value: result.use,
  })
  return result
}

export async function cancelTrialUse(useId: number) {
  const result = await rpc<{ use: TrialUseRow; package: TrialPackageRow }>('sh_shop_trial_use_cancel', { p_use_id: useId })
  await recordCustomerHistory(result.package.customer_id, {
    action: 'trial_use_cancelled',
    description: `${pkgLabel(result.package)} ${useLabel(result.use)} 사용 취소 (${remain(result.package)})`,
    old_value: result.use,
  })
  return result
}

export async function cancelTrial(packageId: number) {
  const result = await rpc<{ package: TrialPackageRow; payment: Payment | null }>('sh_shop_trial_cancel', { p_package_id: packageId })
  await recordCustomerHistory(result.package.customer_id, {
    action: 'trial_cancelled',
    description: `${pkgLabel(result.package)} 등록 취소${result.payment ? ` — 결제 취소 ${describePayment(result.payment)}` : ''}`,
    old_value: result,
  })
  return result
}

export const trialUseLabel = useLabel


/** 업그레이드 (예: 2회 → 4회) — 결제된 패키지면 차액(price - 현재 금액)을 지금 결제, 미결제면 금액만 바뀜.
    price 생략 시 상위 패키지 정가 */
export async function upgradeTrial(packageId: number, to: unknown, usePrepaid: boolean, otherMethod: PaymentMethod | null, price?: number) {
  const { data: cur } = await supabase.from('sh_shop_trial_packages').select('package_code').eq('id', packageId).maybeSingle()
  if (!cur) throw new PaymentError(404, '첫체험 패키지를 찾을 수 없습니다', 'PACKAGE_NOT_FOUND')
  const target = Object.hasOwn(TRIAL_UPGRADES, cur.package_code) ? TRIAL_UPGRADES[cur.package_code as TrialCode] : undefined
  if (!target || to !== target) throw new PaymentError(400, '업그레이드할 수 없는 첫체험권입니다', 'INVALID_UPGRADE')
  const def = TRIAL_PACKAGES[target]
  const from = trialCodeLabel(cur.package_code)
  const result = await rpc<{ package: TrialPackageRow; upgrade: TrialUpgradeRow; payment: Payment | null }>('sh_shop_trial_upgrade', {
    p_package_id: packageId, p_to_code: target, p_basic: def.basic, p_special: def.special, p_months: def.months,
    p_price: price ?? def.price, p_use_prepaid: usePrepaid, p_other_method: otherMethod, p_memo: `${from} → ${def.label} 업그레이드`,
  })
  await recordCustomerHistory(result.package.customer_id, {
    action: 'trial_upgraded',
    description: `${from} → ${def.label} 업그레이드 · ${result.payment ? `차액 ${describePayment(result.payment)}` : `${result.package.price.toLocaleString()}원 미결제`} · ${result.package.expires_on}까지 (${remain(result.package)})`,
    new_value: result,
  })
  return result
}

/** 업그레이드 취소 — 이전 구성·금액·유효기간으로 되돌리고 차액 결제 취소 */
export async function cancelTrialUpgrade(upgradeId: number) {
  const result = await rpc<{ package: TrialPackageRow; upgrade: TrialUpgradeRow; payment: Payment | null }>('sh_shop_trial_upgrade_cancel', { p_upgrade_id: upgradeId })
  await recordCustomerHistory(result.package.customer_id, {
    action: 'trial_upgrade_cancelled',
    description: `${trialCodeLabel(result.upgrade.to_code)} 업그레이드 취소 → ${pkgLabel(result.package)}${result.payment ? ` — 차액 결제 취소 ${describePayment(result.payment)}` : ''}`,
    old_value: result,
  })
  return result
}

/** 결제 id 중 첫체험 결제(패키지 결제 + 업그레이드 차액 결제) → 패키지 id. activeOnly: 유효 패키지·업그레이드만 */
export async function trialPaymentMap(paymentIds: number[], activeOnly = false) {
  const map = new Map<number, number>()
  if (paymentIds.length === 0) return map
  let pq = supabase.from('sh_shop_trial_packages').select('id, payment_id').in('payment_id', paymentIds)
  let uq = supabase.from('sh_shop_trial_upgrades').select('package_id, payment_id, package:sh_shop_trial_packages(status)').in('payment_id', paymentIds)
  if (activeOnly) { pq = pq.eq('status', 'active'); uq = uq.eq('status', 'active') }
  const [p, u] = await Promise.all([pq, uq])
  if (p.error) throw p.error
  if (u.error) throw u.error
  for (const r of p.data ?? []) if (r.payment_id) map.set(r.payment_id, r.id)
  for (const r of u.data ?? []) {
    const pkg = (Array.isArray(r.package) ? r.package[0] : r.package) as { status: string } | null
    if (r.payment_id && (!activeOnly || pkg?.status === 'active')) map.set(r.payment_id, r.package_id)
  }
  return map
}

/** 예약에 연결된 첫체험 사용을 모두 취소 (완료 예약 취소·복원, 결제 취소 시) — 취소 건수 */
export async function cancelReservationTrialUses(reservationId: number) {
  const { data, error } = await supabase.from('sh_shop_trial_uses').select('id').eq('reservation_id', reservationId).eq('status', 'used')
  if (error) throw error
  let count = 0
  for (const u of data ?? []) {
    try {
      await cancelTrialUse(u.id)
      count++
    } catch (e) {
      if (!(e instanceof PaymentError && e.code === 'ALREADY_CANCELLED')) throw e // 동시 요청이 먼저 복원한 경우는 무시
    }
  }
  return count
}

export async function changeTrialPrice(packageId: number, price: number, otherMethod: PaymentMethod | null) {
  const { data: before } = await supabase.from('sh_shop_trial_packages').select('price').eq('id', packageId).maybeSingle()
  const result = await rpc<{ package: TrialPackageRow; payment: Payment | null }>('sh_shop_trial_price', {
    p_package_id: packageId, p_price: price, p_other_method: otherMethod,
  })
  await recordCustomerHistory(result.package.customer_id, {
    action: 'trial_price_changed',
    description: `${pkgLabel(result.package)} 금액 변경 ${(before?.price ?? 0).toLocaleString()}원 → ${price.toLocaleString()}원${result.payment ? ` (${describePayment(result.payment)})` : ''}`,
    new_value: result,
  })
  return result
}

/** 고객별 유효 첫체험권 (여러 개) */
export async function activeTrialsFor(customerIds: number[]) {
  const map = new Map<number, TrialPackageRow[]>()
  const ids = [...new Set(customerIds.filter(Boolean))]
  if (ids.length === 0) return map
  const { data } = await supabase.from('sh_shop_trial_packages').select('*').in('customer_id', ids).eq('status', 'active').order('expires_on')
  for (const p of (data ?? []) as TrialPackageRow[]) if (p.customer_id) map.set(p.customer_id, [...(map.get(p.customer_id) ?? []), p])
  return map
}

/** 예약 행마다 고객의 첫체험 배지 정보(trial) 병합 — 남은 횟수 없으면 null */
export async function withTrial<T extends { customer_id: number | null }>(rows: T[]) {
  const trials = await activeTrialsFor(rows.map(r => r.customer_id ?? 0))
  const today = kstToday()
  return rows.map(r => {
    const pkgs = r.customer_id ? trials.get(r.customer_id) ?? [] : []
    const badge = trialBadgeMany(pkgs, today)
    const p = pickTrialPackage(pkgs, 'basic', today) ?? pickTrialPackage(pkgs, 'special', today) ?? pkgs[0]
    return {
      ...r,
      trial: p && badge
        ? {
            package_id: p.id,
            basic_left: pkgs.reduce((n, x) => n + x.basic_total - x.basic_used, 0),
            special_left: pkgs.reduce((n, x) => n + x.special_total - x.special_used, 0),
            expires_on: p.expires_on, ...badge,
          }
        : null,
    }
  })
}
