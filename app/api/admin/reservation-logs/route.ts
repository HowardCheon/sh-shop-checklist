import { NextRequest, NextResponse } from 'next/server'
import { listReservationLogs, type ReservationLogActor } from '@/lib/reservation-log'

const ACTORS: ReservationLogActor[] = ['admin', 'customer', 'naver']

/* 관리자 — 예약 이력 30건씩. ?before=id 다음 페이지, ?actor=admin|customer|naver 필터 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const before = Number(sp.get('before')) || null
  const actor = ACTORS.find(a => a === sp.get('actor')) ?? null
  try {
    return NextResponse.json({ logs: await listReservationLogs({ before, actor }) })
  } catch (e) {
    console.error('예약 이력 조회 실패', e)
    return NextResponse.json({ error: '조회 실패' }, { status: 500 })
  }
}
