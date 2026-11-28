import { NextRequest, NextResponse } from 'next/server'
import { verifyBearer } from '@/lib/auth'
import { syncNaverSlots } from '@/lib/naver/slot-sync'

/* 네이버 예약 칸 맞추기 — biz_auto 5분 주기 호출 (Bearer NAVER_SYNC_SECRET 또는 CRON_SECRET)
 * 예약 변경 직후에도 각 라우트에서 after() 로 같은 함수를 부르므로, 여기는 빠진 것을 메우는 안전망 */
export async function POST(req: NextRequest) {
  const auth = req.headers.get('authorization')
  if (!verifyBearer(auth, process.env.NAVER_SYNC_SECRET) && !verifyBearer(auth, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  return NextResponse.json(await syncNaverSlots())
}
