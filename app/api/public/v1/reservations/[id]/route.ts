import { NextRequest } from 'next/server'
import { publicApi, readJson } from '@/lib/public-api'
import { updateReservation } from '@/lib/booking/service'
import { syncNaverSlotsLater } from '@/lib/naver/slot-sync'

type Ctx = { params: Promise<{ id: string }> }

/* 예약 수정 — { phone, program_id?, date?, time?, message? } */
export const PATCH = publicApi(async (req: NextRequest, { params }: Ctx) => {
  syncNaverSlotsLater() // 네이버 예약 칸 맞추기 (응답 후)
  const { id } = await params
  return updateReservation(id, await readJson(req))
})
