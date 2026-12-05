import { NextRequest, NextResponse } from 'next/server'
import { supabase } from '@/lib/supabase'
import { BookingError } from '@/lib/booking/errors'
import { MAX_TRIAL_USES, allocateTrialUses, kstToday, trialCodeLabel, trialCodes, validateUse, type TrialPackageRow, type TrialUseRow } from '@/lib/booking/trial'
import { PaymentError, pay, voidPayment, paymentErrorResponse, describePayment, type Payment, type PaymentMethod } from '@/lib/payments'
import { useTrial, cancelTrialUse, trialUseLabel, payTrial, unpayTrial, registerTrials, cancelTrial, upgradeTrial, cancelTrialUpgrade } from '@/lib/trial'

const METHODS: PaymentMethod[] = ['card', 'cash', 'transfer']

/* 시술 완료 + 결제 (+ 첫체험 구매·업그레이드·차감) — 한 번에 처리, 중간에 실패하면 모두 되돌림
   { amount, use_prepaid, other_method?, memo?,
     trials?: [{ package_id?, kind, care_name? }] (한 번에 최대 2개, package_id 생략 시 서버가 배정) | trial?: {…},
     trial_register?: { codes[] }            — 첫체험권 새로 구매 (즉시 결제)
     trial_upgrade?: { package_id, to }       — 첫체험권 업그레이드 (결제된 패키지면 차액 결제)
     trial_payment?: { package_ids[] | package_id } — 미결제 첫체험권 함께 결제 }
   첫체험 결제는 패키지마다 시술 결제와 별도 1건, 같은 선불 사용 여부·결제수단.
   처리 순서: 구매 → 업그레이드 → 미결제 결제 → 시술 결제 → 차감 → 완료 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { amount, use_prepaid, other_method, memo, trial, trials, trial_payment, trial_register, trial_upgrade } = await req.json()

  const value = Number(amount)
  if (!Number.isInteger(value) || value < 0) return NextResponse.json({ error: '결제 금액을 확인하세요' }, { status: 400 })
  if (other_method != null && !METHODS.includes(other_method)) return NextResponse.json({ error: '결제수단 오류' }, { status: 400 })
  const usePrepaid = !!use_prepaid
  const method: PaymentMethod | null = other_method ?? null

  const { data: existing } = await supabase.from('sh_shop_reservations').select('*').eq('id', id).single()
  if (!existing) return NextResponse.json({ error: '예약 없음' }, { status: 404 })
  if (existing.status !== 'scheduled') return NextResponse.json({ error: '예약 상태에서만 완료 처리할 수 있습니다' }, { status: 409 })
  const customerId: number | null = existing.customer_id
  const notMine = () => NextResponse.json({ error: '이 고객의 첫체험권이 아닙니다' }, { status: 400 })
  const ownPackages = async (ids: number[]) => {
    if (!customerId || ids.length === 0 || ids.some(n => !Number.isInteger(n) || n <= 0)) return false
    const { data } = await supabase.from('sh_shop_trial_packages').select('id, customer_id, status').in('id', ids)
    return (data ?? []).length === ids.length && data!.every(p => p.status === 'active' && p.customer_id === customerId)
  }

  // 첫체험 차감 요청 검증 (한 번에 최대 2개)
  const rawTrials: { package_id?: unknown; kind?: unknown; care_name?: unknown }[] = Array.isArray(trials) ? trials : trial ? [trial] : []
  if (rawTrials.length > MAX_TRIAL_USES) return NextResponse.json({ error: `첫체험은 한 번에 ${MAX_TRIAL_USES}개까지 사용할 수 있습니다` }, { status: 400 })
  const trialReqs: { packageId: number | null; kind: 'basic' | 'special'; careName: string | null }[] = []
  for (const t of rawTrials) {
    try {
      const v = validateUse(t?.kind, t?.care_name)
      trialReqs.push({ packageId: t?.package_id == null ? null : Number(t.package_id), kind: v.kind, careName: v.careName })
    } catch (e) {
      return NextResponse.json({ error: e instanceof BookingError ? e.message : '첫체험 입력 오류' }, { status: 400 })
    }
  }
  if (trialReqs.length > 0 && !customerId) return notMine()
  const explicitIds = [...new Set(trialReqs.flatMap(t => (t.packageId == null ? [] : [t.packageId])))]
  if (explicitIds.length > 0 && !(await ownPackages(explicitIds))) return notMine()

  // 첫체험권 구매·업그레이드 검증
  let registerCodes: ReturnType<typeof trialCodes> = []
  if (trial_register) {
    if (!customerId) return NextResponse.json({ error: '고객이 연결된 예약만 첫체험권을 구매할 수 있습니다' }, { status: 400 })
    try {
      registerCodes = trialCodes(trial_register.codes)
    } catch (e) {
      return NextResponse.json({ error: e instanceof BookingError ? e.message : '첫체험 입력 오류' }, { status: 400 })
    }
  }
  const upgradeReq = trial_upgrade ? { packageId: Number(trial_upgrade.package_id), to: trial_upgrade.to } : null
  if (upgradeReq && !(await ownPackages([upgradeReq.packageId]))) return notMine()

  // 미결제 첫체험권 함께 결제
  let trialPayPkgIds: number[] = []
  if (trial_payment) {
    const raw: unknown[] = Array.isArray(trial_payment.package_ids) ? trial_payment.package_ids : [trial_payment.package_id]
    const ids = [...new Set(raw.map(Number))]
    if (!(await ownPackages(ids))) return notMine()
    trialPayPkgIds = ids
  }

  // ── 처리 (실패 시 rollback 이 앞서 한 일을 역순으로 되돌림) ──
  const undo: (() => Promise<unknown>)[] = []
  const rollback = async () => {
    for (const fn of undo.reverse()) await fn().catch(err => console.error('완료 처리 롤백 실패', err))
  }
  const fail = async (e: unknown) => {
    await rollback()
    const { body, status } = e instanceof BookingError ? { body: { error: e.message }, status: 400 } : paymentErrorResponse(e)
    return NextResponse.json(body, { status })
  }
  const notes: string[] = []
  const trialPayments: Payment[] = [] // 첫체험 구매·업그레이드·미결제 결제

  try {
    if (registerCodes.length > 0) {
      const r = await registerTrials(customerId!, registerCodes, usePrepaid, method)
      for (const p of r.packages) undo.push(() => cancelTrial(p.id))
      trialPayments.push(...r.payments)
      notes.push(...r.packages.map((p, i) => `${trialCodeLabel(p.package_code)} 구매${r.payments[i] ? ` ${describePayment(r.payments[i])}` : ''}`))
    }
    if (upgradeReq) {
      const r = await upgradeTrial(upgradeReq.packageId, upgradeReq.to, usePrepaid, method)
      undo.push(() => cancelTrialUpgrade(r.upgrade.id))
      if (r.payment) trialPayments.push(r.payment)
      notes.push(`${trialCodeLabel(r.upgrade.from_code)} → ${trialCodeLabel(r.upgrade.to_code)} 업그레이드${r.payment ? ` 차액 ${describePayment(r.payment)}` : ''}`)
    }
    for (const pkgId of trialPayPkgIds) {
      const r = await payTrial(pkgId, usePrepaid, method)
      undo.push(() => unpayTrial(pkgId))
      trialPayments.push(r.payment)
      notes.push(`첫체험권 결제 ${describePayment(r.payment)}`)
    }
  } catch (e) {
    return fail(e)
  }

  let payment
  try {
    payment = await pay({ customerId, reservationId: existing.id, amount: value, usePrepaid, otherMethod: method, memo: memo?.trim() || null })
    const paymentId = payment.id
    undo.push(() => voidPayment(paymentId))
  } catch (e) {
    return fail(e)
  }

  // 첫체험 차감 (예약 연결) — package_id 없는 것은 구매·업그레이드 반영 후 서버가 배정
  const trialUses: TrialUseRow[] = []
  try {
    if (trialReqs.some(t => t.packageId == null)) {
      const { data: pkgs, error } = await supabase.from('sh_shop_trial_packages').select('*').eq('customer_id', customerId!).eq('status', 'active')
      if (error) throw error
      const sim = (pkgs as TrialPackageRow[]).map(p => ({ ...p }))
      for (const t of trialReqs) {
        const p = t.packageId == null ? null : sim.find(x => x.id === t.packageId)
        if (p) { if (t.kind === 'basic') p.basic_used++; else p.special_used++ }
      }
      const missing = trialReqs.filter(t => t.packageId == null)
      const picked = allocateTrialUses(sim, missing.map(t => t.kind), kstToday())
      missing.forEach((t, i) => { t.packageId = picked[i]?.id ?? null })
      if (missing.some(t => t.packageId == null)) throw new PaymentError(409, '차감할 첫체험권이 없습니다 (남은 횟수 부족)')
    }
    for (const t of trialReqs) {
      const u = (await useTrial(t.packageId!, t.kind, t.careName, null, existing.id)).use
      trialUses.push(u)
      undo.push(() => cancelTrialUse(u.id))
    }
  } catch (e) {
    return fail(e)
  }

  const { data, error } = await supabase
    .from('sh_shop_reservations')
    .update({ status: 'completed', price: value, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'scheduled')
    .select()
    .maybeSingle()
  if (error || !data) {
    await rollback()
    return NextResponse.json({ error: '완료 처리에 실패했습니다' }, { status: error ? 500 : 409 })
  }

  await supabase.from('sh_shop_reservation_history').insert({
    reservation_id: data.id,
    action: 'completed',
    description: `시술 완료 · ${describePayment(payment)}${trialUses.length > 0 ? ` · 첫체험 ${trialUses.map(trialUseLabel).join(', ')} 차감` : ''}${notes.map(n => ` · ${n}`).join('')}`,
    old_value: existing,
    new_value: data,
  })

  return NextResponse.json({ ...data, payment, trial_use: trialUses[0] ?? null, trial_uses: trialUses, trial_payment: trialPayments[0] ?? null, trial_payments: trialPayments })
}
