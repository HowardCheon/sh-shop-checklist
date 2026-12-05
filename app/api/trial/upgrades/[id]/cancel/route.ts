import { NextRequest, NextResponse } from 'next/server'
import { paymentErrorResponse } from '@/lib/payments'
import { cancelTrialUpgrade } from '@/lib/trial'

/* 첫체험권 업그레이드 취소 — 이전 구성으로 되돌리고 차액 결제 취소 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    return NextResponse.json(await cancelTrialUpgrade(Number(id)))
  } catch (e) {
    const { body, status } = paymentErrorResponse(e)
    return NextResponse.json(body, { status })
  }
}
