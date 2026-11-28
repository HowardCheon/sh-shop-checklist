/* 네이버 예약 파트너센터 내부 API — '간단예약관리' 화면이 쓰는 호출을 서버에서 그대로 사용 (공식 API 아님)
 * 인증: 원장님 계정 로그인 쿠키(NID_AUT, NID_SES). 만료되면 401 'jwt unauthenticated' → NaverAuthError
 * 칸 상태: 하루 48칸(30분 단위) hourBit 문자열, '0' = 마감 */

export const NAVER_BUSINESS_ID = process.env.NAVER_BOOKING_BUSINESS_ID || '1750577'
export const NAVER_BIZ_ITEM_ID = process.env.NAVER_BOOKING_ITEM_ID || '8181412'

const BASE = 'https://api-partner.booking.naver.com'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

export class NaverAuthError extends Error {}
export class NaverApiError extends Error {}

type Unit = { unitStartTime: string; isUnitSaleDay: boolean }

export class NaverPartnerApi {
  constructor(private cookie: string) {}

  private headers(extra: Record<string, string> = {}) {
    return {
      cookie: this.cookie,
      accept: 'application/json',
      'content-type': 'application/json; charset=UTF-8',
      'x-booking-naver-role': 'OWNER',
      origin: 'https://partner.booking.naver.com',
      referer: `https://partner.booking.naver.com/bizes/${NAVER_BUSINESS_ID}/simple-management`,
      'user-agent': UA,
      ...extra,
    }
  }

  private async call(path: string, init: { method?: string; body?: unknown; csrf?: string } = {}) {
    const res = await fetch(BASE + path, {
      method: init.method ?? 'GET',
      headers: this.headers(init.csrf ? { 'x-csrf-token': init.csrf } : {}),
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    })
    const text = await res.text()
    if (res.status === 401) throw new NaverAuthError(`네이버 로그인 만료 (${text.slice(0, 80)})`)
    if (!res.ok) throw new NaverApiError(`네이버 API ${res.status} ${path.split('?')[0]} ${text.slice(0, 120)}`)
    return text ? JSON.parse(text) : null
  }

  /** 날짜별 hourBit — [from, to] (양끝 포함, 최대 31일) */
  async getHourBits(from: string, to: string): Promise<Record<string, string>> {
    const q = `startDateTime=${from}T00:00:00&endDateTime=${to}T00:00:00`
    const units = (await this.call(`/v3.0/businesses/${NAVER_BUSINESS_ID}/biz-items/${NAVER_BIZ_ITEM_ID}/hourly-schedules?${q}`)) as Unit[]
    return hourBitsFromUnits(units)
  }

  async setHourBit(day: string, hourBit: string) {
    const { csrfToken } = (await this.call('/v3.1/csrf-token', { method: 'POST' })) as { csrfToken: string }
    await this.call(`/v3.1/businesses/${NAVER_BUSINESS_ID}/biz-items/${NAVER_BIZ_ITEM_ID}/sale-schedules`, {
      method: 'POST', csrf: csrfToken, body: { day, hourBit },
    })
  }
}

/** hourly-schedules 응답(30분 단위) → { 'YYYY-MM-DD': 48자리 hourBit } */
export function hourBitsFromUnits(units: Unit[]): Record<string, string> {
  const days: Record<string, string[]> = {}
  for (const u of units) {
    const date = u.unitStartTime.slice(0, 10)
    const [h, m] = u.unitStartTime.slice(11, 16).split(':').map(Number)
    const bits = (days[date] ??= Array(48).fill('1'))
    bits[h * 2 + (m >= 30 ? 1 : 0)] = u.isUnitSaleDay ? '1' : '0'
  }
  return Object.fromEntries(Object.entries(days).filter(([, b]) => b.length === 48).map(([d, b]) => [d, b.join('')]))
}

/** 'HH:00' → hourBit 위치 */
export const bitIndex = (time: string) => Number(time.slice(0, 2)) * 2 + (time.slice(3, 5) === '30' ? 1 : 0)
