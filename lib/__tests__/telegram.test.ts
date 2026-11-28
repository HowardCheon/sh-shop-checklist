import { describe, it, expect, vi, afterEach } from 'vitest'
import { newReservationMessage, sendTelegram, sendTelegramToAdmin } from '../telegram'

describe('sendTelegram', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  const setEnv = () => { vi.stubEnv('TELEGRAM_BOT_TOKEN', 'S'); vi.stubEnv('TELEGRAM_CHAT_ID', '-100') }
  it('설정된 봇으로 설정된 채팅방에 보낸다', async () => {
    setEnv()
    const calls: { url: string; chat_id: string }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, chat_id: JSON.parse(String(init.body)).chat_id }); return new Response('{}', { status: 200 }) }))
    expect(await sendTelegram('hi')).toBe(true)
    expect(calls).toEqual([{ url: 'https://api.telegram.org/botS/sendMessage', chat_id: '-100' }])
  })
  it('발송 오류는 false 로 돌려준다', async () => {
    setEnv()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down') }))
    expect(await sendTelegram('hi')).toBe(false)
  })
  it('버튼을 주면 inline 버튼으로 붙인다', async () => {
    setEnv()
    const bodies: { reply_markup?: unknown }[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return new Response('{}', { status: 200 }) }))
    await sendTelegram('hi', { text: '📋 예약 확인하기', url: 'https://x.test/?date=2026-10-06&open=1' })
    expect(bodies[0].reply_markup).toEqual({ inline_keyboard: [[{ text: '📋 예약 확인하기', url: 'https://x.test/?date=2026-10-06&open=1' }]] })
  })
  it('설정이 없으면 보내지 않는다', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', ''); vi.stubEnv('TELEGRAM_CHAT_ID', '')
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    expect(await sendTelegram('hi')).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })
})

describe('sendTelegramToAdmin', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  const chatIds = () => {
    const ids: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { ids.push(JSON.parse(String(init.body)).chat_id); return new Response('{}', { status: 200 }) }))
    return ids
  }
  it('오류 알림은 관리자 개인 채팅으로 보낸다', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'S'); vi.stubEnv('TELEGRAM_CHAT_ID', '-100'); vi.stubEnv('TELEGRAM_ADMIN_CHAT_ID', '7')
    const ids = chatIds()
    expect(await sendTelegramToAdmin('err')).toBe(true)
    expect(ids).toEqual(['7'])
  })
  it('관리자 채팅이 없으면 알림방으로 보낸다', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'S'); vi.stubEnv('TELEGRAM_CHAT_ID', '-100'); vi.stubEnv('TELEGRAM_ADMIN_CHAT_ID', '')
    const ids = chatIds()
    await sendTelegramToAdmin('err')
    expect(ids).toEqual(['-100'])
  })
})

const base = {
  name: '홍길동',
  phone: '01012345678',
  date: '2026-10-06',
  startTime: '14:00',
  endTime: '15:00',
  program: '베이직 피부관리',
  durationMin: 60,
  price: 50000,
  isMember: true,
  newCustomer: false,
  message: '첫 방문입니다',
}

describe('newReservationMessage', () => {
  it('예약 내용을 한눈에 보이게 구성', () => {
    const text = newReservationMessage(base)
    expect(text).toContain('📅 <b>새 온라인 예약</b>')
    expect(text).toContain('홍길동 · 010-1234-5678 (🌸 회원 · 기존 고객)')
    expect(text).toContain('10월 6일 (화) 14:00 ~ 15:00')
    expect(text).toContain('베이직 피부관리 (60분) · 50,000원 (회원가)')
    expect(text).toContain('요청사항: 첫 방문입니다')
    expect(text).not.toContain('네이버')
  })
  it('네이버 칸 자동 마감 결과가 있으면 줄 추가', () => {
    expect(newReservationMessage({ ...base, naverNote: '🔒 네이버 칸 자동 마감: 2026-12-01 13:00' })).toContain('🔒 네이버 칸 자동 마감: 2026-12-01 13:00')
  })
  it('비회원·신규, 요청사항 없음', () => {
    const text = newReservationMessage({ ...base, isMember: false, newCustomer: true, price: 80000, message: null })
    expect(text).toContain('(비회원 · 신규 고객)')
    expect(text).toContain('80,000원 (비회원가)')
    expect(text).not.toContain('요청사항')
  })
  it('고객 입력값의 HTML 은 이스케이프', () => {
    const text = newReservationMessage({ ...base, name: '<b>해커</b>', message: 'a & <script>' })
    expect(text).toContain('&lt;b&gt;해커&lt;/b&gt;')
    expect(text).toContain('a &amp; &lt;script&gt;')
  })
})
