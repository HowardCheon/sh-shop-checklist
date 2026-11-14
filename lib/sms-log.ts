/* 예약 문자(확정·전일 안내) 발송 기록 — 성공·실패 모두. 인증번호 문자는 기록하지 않음 */
import { supabase } from '@/lib/supabase'

export type SmsLog = {
  id: number
  kind: 'confirm' | 'remind' | 'location'
  reservation_id: number | null
  customer_name: string | null
  phone: string
  text: string
  status: 'sent' | 'failed'
  reason: string | null
  created_at: string
  reservation?: { start_at: string } | null
}

/** 기록 실패가 발송 결과에 영향을 주지 않도록 오류는 로그만 */
export async function recordSmsLog(r: { kind: 'confirm' | 'remind' | 'location'; reservationId: number | null; customerName: string | null; phone: string; text: string; ok: boolean; reason: string | null }) {
  const { error } = await supabase.from('sh_shop_sms_logs').insert({
    kind: r.kind, reservation_id: r.reservationId, customer_name: r.customerName, phone: r.phone, text: r.text,
    status: r.ok ? 'sent' : 'failed', reason: r.ok ? null : r.reason,
  })
  if (error) console.error('문자 발송 기록 실패', error)
}

/** 최근 발송 기록 한 페이지 (최신순) — before(id)보다 오래된 것만. PK 역순 커서라 기록이 많아져도 앞쪽만 읽음 */
export async function listSmsLogs(limit = 30, before?: number | null): Promise<SmsLog[]> {
  let q = supabase.from('sh_shop_sms_logs').select('*, reservation:sh_shop_reservations(start_at)').order('id', { ascending: false }).limit(limit)
  if (before) q = q.lt('id', before)
  const { data, error } = await q
  if (error) throw error
  return (data ?? []) as SmsLog[]
}
