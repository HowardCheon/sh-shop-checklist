/* 홈페이지·관리자 예약 → 네이버 예약 칸 자동 마감 (날짜 단위로 '맞추기')
 * 그날 막혀야 할 네이버 칸 = 유효 예약 블록 + 관리자 휴무시간 + 휴무일 전체 (rules.naverSlotsForRange)
 * - 열려 있는 칸을 닫으면 sh_shop_naver_closures 에 기록 → 원인이 사라지면 우리가 닫은 칸만 다시 연다
 * - 원장님이 간단예약관리에서 직접 끈 칸은 기록이 없으므로 건드리지 않는다
 * 호출: 예약 변경 직후(after) + biz_auto 5분 주기(/api/naver-slots/sync) */
import { after } from 'next/server'
import { supabase } from '@/lib/supabase'
import { sendTelegramToAdmin } from '@/lib/telegram'
import { naverAllSlots, naverSlotsForRange } from '@/lib/booking/rules'
import { addDays, isoToKst, kstNow, kstToIso, minutesOf } from '@/lib/booking/time'
import { NaverAuthError, NaverPartnerApi, bitIndex } from './partner-api'

export const SYNC_DAYS = 60
const ALERT_EVERY_MS = 12 * 3600_000

/** 로그인 만료 알림 — 알림만 보고 따라 할 수 있게 */
export const NAVER_RELOGIN_MESSAGE = [
  '⚠️ <b>네이버 예약 칸 자동 마감 중단 — 재로그인 필요</b>',
  '홈페이지·관리자 예약 시간을 네이버 예약에서 자동으로 막으려면 원장님 네이버 계정(coffe4685) 로그인이 필요한데, 로그인이 만료됐습니다.',
  '',
  '<b>다시 로그인하는 방법</b> (PC에서)',
  '1. 터미널을 열고 아래 두 줄 실행',
  '<code>cd C:\\ai\\sh_shop_check</code>',
  '<code>node scripts/naver-login.mjs</code>',
  '2. Chrome 창이 뜨면 coffe4685 로 로그인 (<b>로그인 상태 유지</b> 체크)',
  '3. 터미널에 "저장 완료"가 나오면 끝 — 창은 자동으로 닫히고, 5분 안에 자동 마감이 다시 동작합니다',
  '',
  '그동안은 네이버 파트너센터 → 예약 → 간단예약관리에서 홈페이지 예약 시간 칸을 직접 꺼 주세요.',
  '(이 알림은 다시 로그인할 때까지 12시간마다 옵니다)',
].join('\n')

export type DayPlan = { bits: string; close: string[]; reopen: string[]; managed: string[] }

/** 하루치 계획 — bits: 현재 네이버 상태, desired: 막혀야 할 칸, managed: 우리가 닫아 둔 칸 */
export function planDay(bits: string, desired: Iterable<string>, managed: Iterable<string>): DayPlan {
  const b = bits.split('')
  const want = new Set(desired)
  const ours = new Set(managed)
  const close: string[] = []
  const reopen: string[] = []
  const keep = new Set<string>()
  for (const t of [...want].sort()) {
    const i = bitIndex(t)
    if (b[i] === '1') { b[i] = '0'; close.push(t); keep.add(t) }
    else if (ours.has(t)) keep.add(t)          // 이미 우리가 닫아 둔 칸
  }
  for (const t of [...ours].sort()) {
    if (want.has(t)) continue
    const i = bitIndex(t)
    if (b[i] === '0') { b[i] = '1'; reopen.push(t) }
  }
  return { bits: b.join(''), close, reopen, managed: [...keep].sort() }
}

/** own: 네이버 예약 자신의 시술 구간 [start, end) — 이 칸은 네이버가 재고로 관리하므로 닫지 않는다
 *  (닫으면 원장님이 확정할 때 '판매마감으로 예약 확정에 실패' 오류) */
type Range = { date: string; start: number; end: number; own?: { start: number; end: number } }

/** 예약 블록 [start_at, block_end_at) → 날짜별 분 구간. 네이버 예약이면 endAt(시술 끝)까지를 own 으로 */
export function reservationRange(startAt: string, blockEndAt: string, naverEndAt?: string): Range {
  const s = isoToKst(startAt)
  const e = isoToKst(blockEndAt)
  const r: Range = { date: s.date, start: minutesOf(s.time), end: e.date === s.date ? minutesOf(e.time) : 24 * 60 }
  if (naverEndAt) {
    const ne = isoToKst(naverEndAt)
    r.own = { start: r.start, end: ne.date === s.date ? minutesOf(ne.time) : 24 * 60 }
  }
  return r
}

/** 날짜별 막혀야 할 네이버 칸 */
export function desiredSlots(ranges: Range[], closedTimes: { date: string; time: string }[], closedDates: string[]) {
  const out = new Map<string, Set<string>>()
  const add = (date: string, slots: string[]) => {
    if (!slots.length) return
    const set = out.get(date) ?? new Set<string>()
    slots.forEach(s => set.add(s))
    out.set(date, set)
  }
  for (const r of ranges) {
    const slots = naverSlotsForRange(r.date, r.start, r.end)
    add(r.date, r.own ? slots.filter(t => minutesOf(t) < r.own!.start || minutesOf(t) >= r.own!.end) : slots)
  }
  for (const c of closedTimes) add(c.date, naverSlotsForRange(c.date, minutesOf(c.time), minutesOf(c.time) + 30))
  for (const d of closedDates) add(d, naverAllSlots(d))
  return out
}

export type SyncResult =
  | { status: 'ok'; closed: string[]; reopened: string[]; days: number }
  | { status: 'no_session' }
  | { status: 'auth_error' | 'error'; error: string }

/** 오늘부터 days 일을 맞춘다. 실패해도 throw 하지 않음 */
export async function syncNaverSlots(opts: { days?: number; now?: Date; dryRun?: boolean } = {}): Promise<SyncResult> {
  const days = opts.days ?? SYNC_DAYS
  const today = kstNow(opts.now).date
  const last = addDays(today, days - 1)

  const { data: session } = await supabase.from('sh_shop_naver_session').select('cookie, alerted_at').eq('id', 1).maybeSingle()
  if (!session?.cookie) return { status: 'no_session' }
  const api = new NaverPartnerApi(session.cookie)

  try {
    const [resv, slots, dates, managedRows] = await Promise.all([
      supabase.from('sh_shop_reservations').select('start_at, end_at, block_end_at, source').neq('status', 'cancelled')
        .gte('start_at', kstToIso(today, '00:00')).lt('start_at', kstToIso(addDays(last, 1), '00:00')),
      supabase.from('sh_shop_closed_slots').select('date, time').gte('date', today).lte('date', last),
      supabase.from('sh_shop_closed_dates').select('date').gte('date', today).lte('date', last),
      supabase.from('sh_shop_naver_closures').select('date, time').gte('date', today).lte('date', last),
    ])
    for (const r of [resv, slots, dates, managedRows]) if (r.error) throw new Error(`DB 조회 실패: ${r.error.message}`)

    const desired = desiredSlots(
      (resv.data ?? []).map(r => reservationRange(r.start_at, r.block_end_at, r.source === 'naver' ? r.end_at : undefined)),
      slots.data ?? [],
      (dates.data ?? []).map(d => d.date),
    )
    const managed = new Map<string, string[]>()
    for (const m of managedRows.data ?? []) managed.set(m.date, [...(managed.get(m.date) ?? []), m.time])

    const bits: Record<string, string> = {}
    for (let from = today; from <= last; from = addDays(from, 30)) {
      const to = addDays(from, 29) < last ? addDays(from, 29) : last
      Object.assign(bits, await api.getHourBits(from, to))
    }

    const closed: string[] = []
    const reopened: string[] = []
    for (const date of Object.keys(bits).sort()) {
      if (date < today || date > last) continue
      const want = desired.get(date) ?? new Set<string>()
      const ours = managed.get(date) ?? []
      if (!want.size && !ours.length) continue
      const plan = planDay(bits[date], want, ours)
      closed.push(...plan.close.map(t => `${date} ${t}`))
      reopened.push(...plan.reopen.map(t => `${date} ${t}`))
      if (opts.dryRun) continue
      if (plan.bits !== bits[date]) await api.setHourBit(date, plan.bits)
      if (plan.reopen.length) {
        const { error } = await supabase.from('sh_shop_naver_closures').delete().eq('date', date).in('time', plan.reopen)
        if (error) console.error('네이버 칸 기록 삭제 실패', error)
      }
      if (plan.close.length) {
        const { error } = await supabase.from('sh_shop_naver_closures')
          .upsert(plan.close.map(time => ({ date, time })), { onConflict: 'date,time', ignoreDuplicates: true })
        if (error) console.error('네이버 칸 기록 저장 실패', error)
      }
    }
    if (opts.dryRun) return { status: 'ok', closed, reopened, days }

    await supabase.from('sh_shop_naver_closures').delete().lt('date', today)
    await supabase.from('sh_shop_naver_session').update({ ok_at: new Date().toISOString(), error: null, alerted_at: null }).eq('id', 1)
    return { status: 'ok', closed, reopened, days }
  } catch (e) {
    const auth = e instanceof NaverAuthError
    const message = e instanceof Error ? e.message : String(e)
    console.error('네이버 칸 동기화 실패', message)
    const alertDue = !session.alerted_at || Date.now() - Date.parse(session.alerted_at) > ALERT_EVERY_MS
    await supabase.from('sh_shop_naver_session')
      .update({ error: message.slice(0, 300), ...(alertDue ? { alerted_at: new Date().toISOString() } : {}) }).eq('id', 1)
    if (alertDue) {
      await sendTelegramToAdmin(auth ? NAVER_RELOGIN_MESSAGE : `⚠️ <b>네이버 예약 칸 자동 마감 오류</b>\n${message.slice(0, 200)}\n\n그동안은 네이버 파트너센터 → 예약 → 간단예약관리에서 홈페이지 예약 시간 칸을 직접 꺼 주세요.`)
    }
    return { status: auth ? 'auth_error' : 'error', error: message }
  }
}

/** 응답을 보낸 뒤 맞추기 — 예약·휴무 변경 라우트에서 호출 (실패해도 5분 주기 호출이 다시 맞춤) */
export function syncNaverSlotsLater() {
  after(async () => { await syncNaverSlots() })
}

/** 텔레그램 한 줄 요약 */
export function syncSummary(r: SyncResult): string | null {
  if (r.status === 'no_session') return null
  if (r.status !== 'ok') return `⚠️ 네이버 칸 자동 마감 실패 — 간단예약관리에서 직접 꺼 주세요`
  const parts = []
  if (r.closed.length) parts.push(`🔒 네이버 칸 자동 마감: ${r.closed.join(' · ')}`)
  if (r.reopened.length) parts.push(`🔓 네이버 칸 다시 엶: ${r.reopened.join(' · ')}`)
  return parts.join('\n') || null
}
