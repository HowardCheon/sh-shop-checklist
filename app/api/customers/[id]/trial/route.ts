import { NextRequest, NextResponse } from 'next/server'
import { supabase } from '@/lib/supabase'
import { BookingError } from '@/lib/booking/errors'
import { paymentErrorResponse, type PaymentMethod } from '@/lib/payments'
import { registerTrials } from '@/lib/trial'

const METHODS: PaymentMethod[] = ['card', 'cash', 'transfer']

/* 유효 첫체험 패키지들(종류별 1개, 만료일 순) + 사용 내역 + 유효 업그레이드 내역 + 선불 잔액(등록 결제 미리보기용) */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [customer, pkgs] = await Promise.all([
    supabase.from('sh_shop_customers').select('prepaid_cash, prepaid_bonus').eq('id', id).maybeSingle(),
    supabase.from('sh_shop_trial_packages').select('*').eq('customer_id', id).eq('status', 'active').order('expires_on').order('id'),
  ])
  if (customer.error || pkgs.error) return NextResponse.json({ error: '조회 실패' }, { status: 500 })
  if (!customer.data) return NextResponse.json({ error: '고객 없음' }, { status: 404 })
  let uses: unknown[] = []
  let upgrades: unknown[] = []
  if (pkgs.data.length > 0) {
    const ids = pkgs.data.map(p => p.id)
    const [u, g] = await Promise.all([
      supabase.from('sh_shop_trial_uses').select('*').in('package_id', ids).order('created_at', { ascending: false }),
      supabase.from('sh_shop_trial_upgrades').select('*').in('package_id', ids).eq('status', 'active').order('id', { ascending: false }),
    ])
    if (u.error || g.error) return NextResponse.json({ error: '조회 실패' }, { status: 500 })
    uses = u.data
    upgrades = g.data
  }
  return NextResponse.json({ packages: pkgs.data, uses, upgrades, balance: customer.data })
}

/* 첫체험 등록 — { code | codes[], pay_later?, use_prepaid, other_method?, price? } (구성은 서버 상수, codes 여러 개면 종류마다 별도 패키지, 가격 지정은 1종류일 때만)
   pay_later: true 면 결제 없이 등록(미결제), 아니면 등록과 동시에 결제 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: '요청 형식 오류' }, { status: 400 })
  const { code, codes, use_prepaid, other_method, price, pay_later } = body
  if (price !== undefined && price !== null && (!Number.isInteger(price) || price < 0)) return NextResponse.json({ error: '금액은 0원 이상 정수로 입력하세요' }, { status: 400 })
  if (other_method != null && !METHODS.includes(other_method)) return NextResponse.json({ error: '결제수단 오류' }, { status: 400 })
  try {
    const r = await registerTrials(Number(id), codes ?? code, !!use_prepaid, other_method ?? null, price ?? undefined, pay_later === true)
    return NextResponse.json({ ...r, package: r.packages[0], payment: r.payments[0] ?? null })
  } catch (e) {
    if (e instanceof BookingError) return NextResponse.json({ error: e.message }, { status: e.status })
    const { body, status } = paymentErrorResponse(e)
    return NextResponse.json(body, { status })
  }
}
