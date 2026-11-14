/* 네이버 예약 → 우리 예약 테이블 (source='naver')
 * biz_auto 가 네이버 예약 알림 메일을 읽어 호출. 예약으로 넣으면 홈페이지 가능 시간·관리자 달력·겹침 제약이 그대로 적용된다.
 * 고객 문자는 보내지 않는다(문자는 관리자 버튼으로만 발송). */
import { supabase } from '@/lib/supabase'
import { BUFFER_MIN, businessHours } from './rules'
import { isValidDate, isValidTime, kstToIso } from './time'
import { normalizePhone } from './phone'

/** 메뉴명에 '(80분)'이 없을 때 — 네이버 1칸 */
export const NAVER_DEFAULT_DURATION_MIN = 60

export type NaverSyncInput = {
  action: 'upsert' | 'cancel'
  naverId: string | null
  date: string
  time: string
  durationMin: number | null
  menu: string | null
  name: string | null
  phone: string | null
}

export type NaverSyncResult =
  | { result: 'created' | 'updated' | 'unchanged' | 'cancelled' | 'not_found'; reservationId?: number }
  | { result: 'conflict'; conflicts: { id: number; name: string; start_at: string; end_at: string }[] }
  | { result: 'invalid'; error: string }

export function parseNaverSyncInput(body: unknown): NaverSyncInput | string {
  const b = (body ?? {}) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const action = b.action === 'cancel' ? 'cancel' : b.action === 'upsert' ? 'upsert' : null
  if (!action) return 'action 은 upsert | cancel'
  const date = str(b.date)
  const time = str(b.time)
  if (!isValidDate(date) || !isValidTime(time)) return '날짜(YYYY-MM-DD)/시간(HH:mm) 형식 오류'
  const dur = typeof b.durationMin === 'number' && b.durationMin > 0 && b.durationMin <= 300 ? Math.round(b.durationMin) : null
  return { action, naverId: str(b.naverId), date, time, durationMin: dur, menu: str(b.menu), name: str(b.name), phone: str(b.phone) }
}

/** 예약번호가 없을 때는 날짜·시간으로 같은 예약을 찾는다 */
export const naverKey = (i: Pick<NaverSyncInput, 'naverId' | 'date' | 'time'>) => i.naverId ?? `dt:${i.date}T${i.time}`

/** '[페이셜] 플라즈마 관리 (80분)' → '플라즈마 관리' */
export const menuBaseName = (menu: string) => menu.replace(/^\s*\[[^\]]*\]\s*/, '').replace(/\s*\(\d{2,3}분\)\s*$/, '').trim()

export async function syncNaverBooking(input: NaverSyncInput): Promise<NaverSyncResult> {
  const key = naverKey(input)
  const { data: existing, error: findErr } = await supabase
    .from('sh_shop_reservations').select('id, start_at, end_at, status, customer_id').eq('naver_booking_id', key).maybeSingle()
  if (findErr) throw findErr

  if (input.action === 'cancel') {
    if (!existing || existing.status === 'cancelled') return { result: 'not_found' }
    const { error } = await supabase.from('sh_shop_reservations')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', existing.id)
    if (error) throw error
    await history(existing.id, existing.customer_id, 'cancelled', '네이버 예약 취소')
    return { result: 'cancelled', reservationId: existing.id }
  }

  if (!businessHours(input.date)) return { result: 'invalid', error: '휴무일' }
  const duration = input.durationMin ?? NAVER_DEFAULT_DURATION_MIN
  const startIso = kstToIso(input.date, input.time)
  const endMs = Date.parse(startIso) + duration * 60_000
  const endIso = new Date(endMs).toISOString()
  const blockEndIso = new Date(endMs + BUFFER_MIN * 60_000).toISOString()

  if (existing && existing.status !== 'cancelled' && Date.parse(existing.start_at) === Date.parse(startIso) && Date.parse(existing.end_at) === endMs) {
    return { result: 'unchanged', reservationId: existing.id }
  }

  const product = input.menu ? await findProduct(menuBaseName(input.menu)) : null
  const phone = safePhone(input.phone)
  const customerId = existing?.customer_id ?? (phone ? await findCustomerId(phone) : null)
  const row = {
    customer_name: input.name ?? '네이버 예약',
    customer_phone: phone,
    customer_id: customerId,
    product_id: product?.id ?? null,
    product_name: product?.name ?? (input.menu ? menuBaseName(input.menu) : null),
    duration_min: duration,
    start_at: startIso,
    end_at: endIso,
    block_end_at: blockEndIso,
    status: 'scheduled',
    source: 'naver',
    naver_booking_id: key,
    memo: `네이버 예약${input.naverId ? ` #${input.naverId}` : ''}${input.durationMin ? '' : ` · 소요시간 미확인(${duration}분으로 등록)`}`,
    updated_at: new Date().toISOString(),
  }

  const { data, error } = existing
    ? await supabase.from('sh_shop_reservations').update(row).eq('id', existing.id).select('id').single()
    : await supabase.from('sh_shop_reservations').insert(row).select('id').single()
  if (error?.code === '23P01') return { result: 'conflict', conflicts: await overlapping(startIso, blockEndIso, existing?.id) }
  if (error || !data) throw error ?? new Error('저장 실패')
  await history(data.id, customerId, existing ? 'updated' : 'created', existing ? '네이버 예약 변경' : '네이버 예약 신청')
  return { result: existing ? 'updated' : 'created', reservationId: data.id }
}

/** 네이버 메일은 번호를 가릴 수 있음(010-****-1234) → 형식이 맞을 때만 사용 */
function safePhone(raw: string | null) {
  try { return raw ? normalizePhone(raw) : null } catch { return null }
}

async function findProduct(name: string) {
  if (!name) return null
  const { data } = await supabase.from('sh_shop_products').select('id, name')
    .eq('category', 'service').eq('is_active', true).eq('name', name).limit(1).maybeSingle()
  return data
}

async function findCustomerId(phone: string) {
  const { data } = await supabase.from('sh_shop_customers').select('id').eq('phone', phone).maybeSingle()
  return data?.id ?? null
}

async function overlapping(startIso: string, blockEndIso: string, excludeId?: number) {
  let q = supabase.from('sh_shop_reservations').select('id, customer_name, start_at, end_at')
    .neq('status', 'cancelled').eq('allow_overlap', false).lt('start_at', blockEndIso).gt('block_end_at', startIso)
  if (excludeId) q = q.neq('id', excludeId)
  const { data } = await q
  return (data ?? []).map(r => ({ id: r.id, name: r.customer_name, start_at: r.start_at, end_at: r.end_at }))
}

async function history(reservationId: number, customerId: number | null, action: 'created' | 'updated' | 'cancelled', description: string) {
  const tasks = [supabase.from('sh_shop_reservation_history').insert({ reservation_id: reservationId, action, actor: 'naver', description })]
  if (customerId) {
    tasks.push(supabase.from('sh_shop_customer_history').insert({
      customer_id: customerId, reservation_id: reservationId, action: `reservation_${action}`, actor: 'external', description,
    }))
  }
  for (const r of await Promise.all(tasks)) if (r.error) console.error('이력 기록 실패', r.error)
}
