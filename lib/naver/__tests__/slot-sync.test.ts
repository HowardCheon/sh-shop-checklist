import { describe, it, expect, vi } from 'vitest'
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/telegram', () => ({ sendTelegramToAdmin: vi.fn() }))
import { planDay, desiredSlots, reservationRange, syncSummary } from '../slot-sync'
import { hourBitsFromUnits, bitIndex } from '../partner-api'
import { naverAllSlots } from '@/lib/booking/rules'

const ALL = '1'.repeat(48)
const closedAt = (bits: string, ...times: string[]) => times.every(t => bits[bitIndex(t)] === '0')

describe('hourBit', () => {
  it('정각·30분 위치', () => {
    expect(bitIndex('00:00')).toBe(0)
    expect(bitIndex('19:00')).toBe(38)   // 실제 간단예약관리에서 19시를 끄면 39번째 자리가 0
    expect(bitIndex('19:30')).toBe(39)
  })
  it('hourly-schedules 응답 → 날짜별 48자리', () => {
    const units = Array.from({ length: 48 }, (_, i) => ({
      unitStartTime: `2026-12-30 ${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}:00`,
      isUnitSaleDay: i !== 38,
    }))
    expect(hourBitsFromUnits(units)).toEqual({ '2026-12-30': '111111111111111111111111111111111111110111111111' })
  })
})

describe('planDay', () => {
  it('열린 칸을 닫고 우리 기록에 남김', () => {
    const p = planDay(ALL, ['13:00', '14:00'], [])
    expect(p.close).toEqual(['13:00', '14:00'])
    expect(p.managed).toEqual(['13:00', '14:00'])
    expect(closedAt(p.bits, '13:00', '14:00')).toBe(true)
  })
  it('원장님이 직접 끈 칸은 우리 기록에 넣지 않고, 나중에 열지도 않음', () => {
    const owner = planDay(ALL, ['15:00'], []).bits          // 15시를 직접 끈 상태
    const p = planDay(owner, ['15:00'], [])
    expect(p.close).toEqual([])
    expect(p.managed).toEqual([])
    expect(planDay(owner, [], []).reopen).toEqual([])
  })
  it('원인이 사라지면 우리가 닫은 칸만 다시 엶', () => {
    const now = planDay(ALL, ['13:00', '14:00', '16:00'], []).bits
    const p = planDay(now, ['16:00'], ['13:00', '14:00', '16:00'])
    expect(p.reopen).toEqual(['13:00', '14:00'])
    expect(p.managed).toEqual(['16:00'])
    expect(p.bits[bitIndex('13:00')]).toBe('1')
    expect(closedAt(p.bits, '16:00')).toBe(true)
  })
  it('우리가 닫았는데 누가 다시 켰으면 다시 닫음', () => {
    const p = planDay(ALL, ['13:00'], ['13:00'])
    expect(p.close).toEqual(['13:00'])
  })
  it('바뀔 게 없으면 그대로', () => {
    const bits = planDay(ALL, ['13:00'], []).bits
    const p = planDay(bits, ['13:00'], ['13:00'])
    expect(p.bits).toBe(bits)
    expect(p.close).toEqual([])
    expect(p.reopen).toEqual([])
  })
})

describe('desiredSlots', () => {
  it('예약 블록(정리시간 포함) + 휴무시간 + 휴무일', () => {
    // 화 13:00~14:20(80분) + 정리 10분 → 블록 끝 14:30 → 13·14시 칸
    const r = reservationRange('2026-12-01T04:00:00.000Z', '2026-12-01T05:30:00.000Z')
    expect(r).toEqual({ date: '2026-12-01', start: 780, end: 870 })
    const d = desiredSlots([r], [{ date: '2026-12-02', time: '10:30' }], ['2026-12-03'])
    expect([...d.get('2026-12-01')!]).toEqual(['13:00', '14:00'])
    expect([...d.get('2026-12-02')!]).toEqual(['10:00'])   // 10:30~11:00 휴무 → 10시 칸 (11시 칸은 50분 시술이면 안 겹침)
    expect([...d.get('2026-12-03')!]).toEqual(naverAllSlots('2026-12-03'))
  })
  it('네이버 예약은 자기 시술 칸을 닫지 않음 (확정 실패 방지)', () => {
    // 월 19:00~19:50 네이버 예약 → 19시 칸은 네이버가 관리
    const one = reservationRange('2026-11-30T10:00:00.000Z', '2026-11-30T11:00:00.000Z', '2026-11-30T10:50:00.000Z')
    expect(desiredSlots([one], [], []).get('2026-11-30')).toBeUndefined()
    // 화 10:00~11:20 네이버 예약 → 10·11시 칸 모두 자기 칸
    const two = reservationRange('2026-12-01T01:00:00.000Z', '2026-12-01T02:30:00.000Z', '2026-12-01T02:20:00.000Z')
    expect(desiredSlots([two], [], []).get('2026-12-01')).toBeUndefined()
    // 같은 날 홈페이지 예약이 그 칸을 막아야 하면 닫음
    const web = reservationRange('2026-12-01T01:00:00.000Z', '2026-12-01T02:30:00.000Z')
    expect([...desiredSlots([two, web], [], []).get('2026-12-01')!]).toEqual(['10:00', '11:00'])
  })
  it('토요일은 16시 칸까지, 일요일은 없음', () => {
    expect(naverAllSlots('2026-12-05').at(-1)).toBe('16:00')
    expect(naverAllSlots('2026-12-06')).toEqual([])
  })
})

describe('syncSummary', () => {
  it('결과 한 줄', () => {
    expect(syncSummary({ status: 'ok', closed: ['2026-12-01 13:00'], reopened: [], days: 60 })).toBe('🔒 네이버 칸 자동 마감: 2026-12-01 13:00')
    expect(syncSummary({ status: 'no_session' })).toBeNull()
    expect(syncSummary({ status: 'auth_error', error: 'x' })).toContain('직접 꺼 주세요')
  })
})
