import { NextRequest, NextResponse } from 'next/server'
import { supabase } from '@/lib/supabase'
import { BookingError } from '@/lib/booking/errors'
import { MAX_TRIAL_USES, validateUse, type TrialUseRow } from '@/lib/booking/trial'
import { pay, voidPayment, paymentErrorResponse, describePayment, type PaymentMethod } from '@/lib/payments'
import { useTrial, cancelTrialUse, trialUseLabel, payTrial, unpayTrial } from '@/lib/trial'

const METHODS: PaymentMethod[] = ['card', 'cash', 'transfer']

/* 시술 완료 + 결제 (+ 첫체험 차감) — { amount, use_prepaid, other_method?, memo?, trials?: [{ package_id, kind, care_name? }] (한 번에 최대 2개) | trial?: {…}, trial_payment?: { package_ids[] | package_id } }
   trial_payment: 미결제 첫체험권(여러 개 가능)을 함께 결제 (패키지마다 시술 결제와 별도 1건, 같은 선불 사용 여부·결제수단) */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { amount, use_prepaid, other_method, memo, trial, trials, trial_payment } = await req.json()

  const value = Number(amount)
  if (!Number.isInteger(value) || value < 0) return NextResponse.json({ error: '결제 금액을 확인하세요' }, { status: 400 })
  if (other_method != null && !METHODS.includes(other_method)) return NextResponse.json({ error: '결제수단 오류' }, { status: 400 })

  const { data: existing } = await supabase.from('sh_shop_reservations').select('*').eq('id', id).single()
  if (!existing) return NextResponse.json({ error: '예약 없음' }, { status: 404 })
  if (existing.status !== 'scheduled') return NextResponse.json({ error: '예약 상태에서만 완료 처리할 수 있습니다' }, { status: 409 })

  // 첫체험 차감 요청 검증 (한 번에 최대 2개) — 이 예약 고객의 유효 첫체험권이어야 함
  const rawTrials: { package_id?: unknown; kind?: unknown; care_name?: unknown }[] = Array.isArray(trials) ? trials : trial ? [trial] : []
  if (rawTrials.length > MAX_TRIAL_USES) return NextResponse.json({ error: `첫체험은 한 번에 ${MAX_TRIAL_USES}개까지 사용할 수 있습니다` }, { status: 400 })
  const trialReqs: { packageId: number; kind: 'basic' | 'special'; careName: string | null }[] = []
  for (const t of rawTrials) {
    try {
      const v = validateUse(t?.kind, t?.care_name)
      trialReqs.push({ packageId: Number(t.package_id), kind: v.kind, careName: v.careName })
    } catch (e) {
      return NextResponse.json({ error: e instanceof BookingError ? e.message : '첫체험 입력 오류' }, { status: 400 })
    }
  }
  if (trialReqs.length > 0) {
    const ids = [...new Set(trialReqs.map(t => t.packageId))]
    const { data: pkgs } = await supabase.from('sh_shop_trial_packages').select('id, customer_id, status').in('id', ids.filter(n => Number.isInteger(n) && n > 0))
    if (!existing.customer_id || (pkgs ?? []).length !== ids.length || pkgs!.some(p => p.status !== 'active' || p.customer_id !== existing.customer_id)) {
      return NextResponse.json({ error: '이 고객의 첫체험권이 아닙니다' }, { status: 400 })
    }
  }

  // 미결제 첫체험권 함께 결제 — 이 예약 고객의 유효 패키지여야 함
  let trialPayPkgIds: number[] = []
  if (trial_payment) {
    const raw: unknown[] = Array.isArray(trial_payment.package_ids) ? trial_payment.package_ids : [trial_payment.package_id]
    const ids = [...new Set(raw.map(Number))].filter(n => Number.isInteger(n) && n > 0)
    const { data: pkgs } = await supabase.from('sh_shop_trial_packages').select('id, customer_id, status').in('id', ids)
    if (ids.length === 0 || !existing.customer_id || (pkgs ?? []).length !== ids.length
      || pkgs!.some(p => p.status !== 'active' || p.customer_id !== existing.customer_id)) {
      return NextResponse.json({ error: '이 고객의 첫체험권이 아닙니다' }, { status: 400 })
    }
    trialPayPkgIds = ids
  }
  const trialPaid: Awaited<ReturnType<typeof payTrial>>[] = []
  const rollbackTrialPay = async () => {
    for (const t of trialPaid) await unpayTrial(t.package.id).catch(err => console.error('첫체험 결제 롤백 실패', err))
  }
  for (const pkgId of trialPayPkgIds) {
    try {
      trialPaid.push(await payTrial(pkgId, !!use_prepaid, other_method ?? null))
    } catch (e) {
      await rollbackTrialPay()
      const { body, status } = paymentErrorResponse(e)
      return NextResponse.json(body, { status })
    }
  }

  let payment
  try {
    payment = await pay({
      customerId: existing.customer_id,
      reservationId: existing.id,
      amount: value,
      usePrepaid: !!use_prepaid,
      otherMethod: other_method ?? null,
      memo: memo?.trim() || null,
    })
  } catch (e) {
    await rollbackTrialPay()
    const { body, status } = paymentErrorResponse(e)
    return NextResponse.json(body, { status })
  }

  // 첫체험 차감 (예약 연결) — 하나라도 실패하면 앞서 차감한 것·결제 되돌림
  const trialUses: TrialUseRow[] = []
  const rollbackTrialUses = async () => {
    for (const u of trialUses) await cancelTrialUse(u.id).catch(err => console.error('첫체험 롤백 실패', err))
  }
  for (const t of trialReqs) {
    try {
      trialUses.push((await useTrial(t.packageId, t.kind, t.careName, null, existing.id)).use)
    } catch (e) {
      await rollbackTrialUses()
      await voidPayment(payment.id).catch(err => console.error('결제 롤백 실패', err))
      await rollbackTrialPay()
      const { body, status } = paymentErrorResponse(e)
      return NextResponse.json(body, { status })
    }
  }

  const { data, error } = await supabase
    .from('sh_shop_reservations')
    .update({ status: 'completed', price: value, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'scheduled')
    .select()
    .maybeSingle()
  if (error || !data) {
    // 상태 변경 실패 시 첫체험 차감·결제 되돌림
    await rollbackTrialUses()
    await voidPayment(payment.id).catch(err => console.error('결제 롤백 실패', err))
    await rollbackTrialPay()
    return NextResponse.json({ error: '완료 처리에 실패했습니다' }, { status: error ? 500 : 409 })
  }

  await supabase.from('sh_shop_reservation_history').insert({
    reservation_id: data.id,
    action: 'completed',
    description: `시술 완료 · ${describePayment(payment)}${trialUses.length > 0 ? ` · 첫체험 ${trialUses.map(trialUseLabel).join(', ')} 차감` : ''}${trialPaid.map(t => ` · 첫체험권 결제 ${describePayment(t.payment)}`).join('')}`,
    old_value: existing,
    new_value: data,
  })

  return NextResponse.json({ ...data, payment, trial_use: trialUses[0] ?? null, trial_uses: trialUses, trial_payment: trialPaid[0]?.payment ?? null, trial_payments: trialPaid.map(t => t.payment) })
}
