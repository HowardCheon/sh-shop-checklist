import { NextRequest } from 'next/server'
import { publicApi, readJson } from '@/lib/public-api'
import { cancelReservation } from '@/lib/booking/service'
import { syncNaverSlotsLater } from '@/lib/naver/slot-sync'

type Ctx = { params: Promise<{ id: string }> }

/* 예약 취소 — { phone, reason? } */
export const POST = publicApi(async (req: NextRequest, { params }: Ctx) => {
  syncNaverSlotsLater() // 네이버 예약 칸 맞추기 (응답 후)
  const { id } = await params
  return cancelReservation(id, await readJson(req))
})
