import { NextRequest, NextResponse } from 'next/server'
import { listSmsLogs } from '@/lib/sms-log'
import { LOG_PAGE_SIZE } from '@/lib/log-page'

/* 관리자 — 문자 발송 기록 30건씩 (인증번호 문자 제외). ?before=id 로 다음 페이지 */
export async function GET(req: NextRequest) {
  const before = Number(req.nextUrl.searchParams.get('before')) || null
  try {
    return NextResponse.json({ logs: await listSmsLogs(LOG_PAGE_SIZE, before) })
  } catch (e) {
    console.error('문자 기록 조회 실패', e)
    return NextResponse.json({ error: '조회 실패' }, { status: 500 })
  }
}
