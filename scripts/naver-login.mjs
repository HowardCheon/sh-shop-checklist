// 네이버 예약 칸 자동 마감용 로그인 — 원장님 네이버 계정(coffe4685) 쿠키를 DB(sh_shop_naver_session)에 저장
// 사용법: node scripts/naver-login.mjs
//   PC에 설치된 Chrome 창이 열리면 로그인 (꼭 '로그인 상태 유지' 체크) → 파트너센터가 열리면 자동 저장 후 창이 닫힘
//   로그인이 만료됐다는 텔레그램 알림을 받으면 다시 실행
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'

for (const f of ['.env.local', '.env']) {
  if (!fs.existsSync(f)) continue
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}
const BIZ = process.env.NAVER_BOOKING_BUSINESS_ID || '1750577'
const ITEM = process.env.NAVER_BOOKING_ITEM_ID || '8181412'
const SB_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!SB_URL || !SB_KEY) throw new Error('.env.local 에 NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 가 필요합니다')

// 로그인 상태를 남겨 두는 전용 프로필 (다음 실행 때 이미 로그인돼 있으면 바로 저장)
const profile = path.join(os.homedir(), '.naver-booking-login')
const ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: false, viewport: null })
const page = ctx.pages()[0] ?? await ctx.newPage()
await page.goto(`https://nid.naver.com/nidlogin.login?url=${encodeURIComponent(`https://partner.booking.naver.com/bizes/${BIZ}`)}`)
console.log('브라우저에서 네이버 로그인해 주세요 ("로그인 상태 유지" 체크). 최대 10분 기다립니다…')
await page.waitForURL(u => u.hostname === 'partner.booking.naver.com', { timeout: 10 * 60_000 })

const cookies = (await ctx.cookies('https://api-partner.booking.naver.com')).filter(c => ['NID_AUT', 'NID_SES'].includes(c.name))
if (cookies.length < 2) throw new Error('로그인 쿠키(NID_AUT, NID_SES)를 찾지 못했습니다')
const cookie = cookies.map(c => `${c.name}=${c.value}`).join('; ')

// 서버와 같은 방식으로 호출해 보고 저장
const day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
const res = await fetch(`https://api-partner.booking.naver.com/v3.0/businesses/${BIZ}/biz-items/${ITEM}/hourly-schedules?startDateTime=${day}T00:00:00&endDateTime=${day}T00:00:00`, {
  headers: { cookie, accept: 'application/json', 'x-booking-naver-role': 'OWNER', referer: 'https://partner.booking.naver.com/' },
})
if (!res.ok) throw new Error(`네이버 확인 호출 실패 ${res.status} ${(await res.text()).slice(0, 100)}`)

const save = await fetch(`${SB_URL}/rest/v1/sh_shop_naver_session?on_conflict=id`, {
  method: 'POST',
  headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
  body: JSON.stringify({ id: 1, cookie, updated_at: new Date().toISOString(), error: null, alerted_at: null }),
})
if (!save.ok) throw new Error(`DB 저장 실패 ${save.status} ${await save.text()}`)

for (const c of cookies) console.log(`  ${c.name}: ${c.expires > 0 ? `만료 ${new Date(c.expires * 1000).toLocaleString('ko-KR')}` : '브라우저 세션 (로그인 상태 유지 아님)'}`)
console.log('저장 완료 — 네이버 예약 칸 자동 마감이 이 로그인으로 동작합니다.')
await ctx.close()
