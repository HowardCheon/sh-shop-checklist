import { NextRequest, NextResponse } from 'next/server'
import { paymentErrorResponse, type PaymentMethod } from '@/lib/payments'
import { upgradeTrial } from '@/lib/trial'

const METHODS: PaymentMethod[] = ['card', 'cash', 'transfer']

/* 첫체험권 업그레이드 (2회 → 4회) — { to, use_prepaid, other_method?, price? } 결제된 패키지면 차액을 지금 결제 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { to, use_prepaid, other_method, price } = await req.json().catch(() => ({}))
  if (other_method != null && !METHODS.includes(other_method)) return NextResponse.json({ error: '결제수단 오류' }, { status: 400 })
  if (price != null && (!Number.isInteger(price) || price < 0)) return NextResponse.json({ error: '금액은 0원 이상 정수로 입력하세요' }, { status: 400 })
  try {
    return NextResponse.json(await upgradeTrial(Number(id), to, use_prepaid === true, other_method ?? null, price ?? undefined))
  } catch (e) {
    const { body, status } = paymentErrorResponse(e)
    return NextResponse.json(body, { status })
  }
}
