import { NextRequest, NextResponse } from 'next/server'
import { verifyBearer } from '@/lib/auth'
import { parseNaverSyncInput, syncNaverBooking } from '@/lib/booking/naver-sync'
import { syncNaverSlotsLater } from '@/lib/naver/slot-sync'

/* biz_auto 전용 — 네이버 예약 메일을 예약으로 반영 (Bearer NAVER_SYNC_SECRET)
 * POST { action: 'upsert'|'cancel', naverId, date, time, durationMin, menu, name, phone }
 * → { result: created|updated|unchanged|cancelled|not_found|conflict|invalid, ... } */
export async function POST(req: NextRequest) {
  if (!verifyBearer(req.headers.get('authorization'), process.env.NAVER_SYNC_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  syncNaverSlotsLater() // 네이버 예약도 뒤 칸까지 막기 (응답 후)
  const input = parseNaverSyncInput(await req.json().catch(() => null))
  if (typeof input === 'string') return NextResponse.json({ result: 'invalid', error: input }, { status: 400 })
  try {
    return NextResponse.json(await syncNaverBooking(input))
  } catch (e) {
    console.error('네이버 예약 동기화 실패', e)
    return NextResponse.json({ error: '저장 실패' }, { status: 500 })
  }
}
