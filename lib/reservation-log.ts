/* 관리자 > 예약 이력 — 예약 생성·변경·취소·완료·삭제 기록 (문자 발송 기록은 '보낸 문자' 탭에서 봄) */
import { supabase } from '@/lib/supabase'
import { LOG_PAGE_SIZE } from '@/lib/log-page'

export type ReservationLogActor = 'admin' | 'customer' | 'naver'

export type ReservationLog = {
  id: number
  reservation_id: number | null
  action: string
  actor: ReservationLogActor
  description: string | null
  changed_at: string
  reservation: { customer_name: string; product_name: string | null; start_at: string; status: string } | null
}

/** 최신순 한 페이지 — before(id)보다 오래된 것만. PK 역순 커서라 기록이 많아져도 앞쪽만 읽음 */
export async function listReservationLogs(opts: { before?: number | null; actor?: ReservationLogActor | null } = {}): Promise<ReservationLog[]> {
  let q = supabase.from('sh_shop_reservation_history')
    .select('id, reservation_id, action, actor, description, changed_at, reservation:sh_shop_reservations(customer_name, product_name, start_at, status)')
    .neq('action', 'sms')
    .order('id', { ascending: false })
    .limit(LOG_PAGE_SIZE)
  if (opts.before) q = q.lt('id', opts.before)
  if (opts.actor) q = q.eq('actor', opts.actor)
  const { data, error } = await q
  if (error) throw error
  return (data ?? []) as unknown as ReservationLog[]
}
