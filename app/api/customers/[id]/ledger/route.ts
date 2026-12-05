import { NextRequest, NextResponse } from 'next/server'
import { supabase } from '@/lib/supabase'
import { trialPaymentMap } from '@/lib/trial'

/* 선불 잔액 + 원장 + 결제 내역 + 고객 이력 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [customer, ledger, payments, history] = await Promise.all([
    supabase.from('sh_shop_customers').select('prepaid_cash, prepaid_bonus').eq('id', id).single(),
    supabase.from('sh_shop_prepaid_ledger').select('*').eq('customer_id', id).order('created_at', { ascending: false }).limit(100),
    supabase.from('sh_shop_payments').select('*').eq('customer_id', id).order('created_at', { ascending: false }).limit(100),
    supabase.from('sh_shop_customer_history').select('id, action, actor, description, created_at').eq('customer_id', id).order('created_at', { ascending: false }).limit(50),
  ])
  if (customer.error || ledger.error || payments.error || history.error) {
    return NextResponse.json({ error: '조회 실패' }, { status: 500 })
  }
  // 유효 첫체험권 결제 표시 — 이 결제는 일반 취소가 막혀 있고 미결제로 되돌려야 함
  const payIds = payments.data.map(p => p.id)
  let trialByPayment: Map<number, number>
  try {
    trialByPayment = await trialPaymentMap(payIds, true) // 패키지 결제 + 업그레이드 차액 결제
  } catch {
    return NextResponse.json({ error: '조회 실패' }, { status: 500 })
  }
  return NextResponse.json({
    balance: customer.data,
    ledger: ledger.data,
    payments: payments.data.map(p => ({ ...p, trial_package_id: trialByPayment.get(p.id) ?? null })),
    history: history.data,
  })
}
