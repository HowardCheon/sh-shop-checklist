// 첫체험권 업그레이드(2회 → 4회) + 완료 한 번에 처리 점검 — 사용법: node scripts/trial-upgrade-smoke.mjs [baseUrl]
import { adminClient, check, cleanupTestData, finish, sql } from './smoke-lib.mjs'

const BASE = process.argv[2] || 'http://localhost:3210'
const call = await adminClient(BASE)
const day = new Date(Date.now() + 9 * 3600e3 + 24 * 86400e3).toISOString().slice(0, 10)
const LOWER = { id: 11, name: '하체관리', price: 120000 }
const TRIAL = { id: 18, name: '첫체험(스톤 등 근막 순환케어)', price: 109000 }
const newResv = (cid, phone, time, prod = LOWER) => call('POST', '/api/reservations', {
  customer_name: '업그레이드테스트', customer_phone: phone, customer_id: cid, product_id: prod.id, product_name: prod.name,
  duration_min: 60, start_at: `${day}T${time}:00+09:00`, price: prod.price,
})
const newCustomer = async (name, phone) => (await call('POST', '/api/customers', { name, phone })).body
const pkgOf = async cid => (await sql(`select * from sh_shop_trial_packages where customer_id = ${cid} and status = 'active'`))[0]
const paidOf = async cid => sql(`select id, reservation_id, total_amount, other_method from sh_shop_payments where customer_id = ${cid} and status = 'paid' order by id`)
const kst = n => { const d = new Date(Date.now() + 9 * 3600e3); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10) }

await cleanupTestData()
try {
  // 1. 2회권(결제) + 베이직 사용 → 고객 상세에서 업그레이드 → 차액 140,000 별도 결제
  const A = await newCustomer('업그레이드A', '010-9999-0081')
  let r = await call('POST', `/api/customers/${A.id}/trial`, { code: 'trial2', other_method: 'card' })
  const p2 = r.body.package
  await call('POST', `/api/trial/${p2.id}/use`, { kind: 'basic' })
  r = await call('POST', `/api/trial/${p2.id}/upgrade`, { to: 'trial4', other_method: 'cash' })
  let pk = await pkgOf(A.id)
  check('업그레이드 200 · 차액 결제 140,000 (현금)', r.status === 200 && r.body.payment?.total_amount === 140000 && r.body.payment.other_method === 'cash', r)
  check('같은 패키지가 4회권으로 · 사용 기록 유지 · 249,000 · 유효기간 오늘+3개월',
    pk.id === p2.id && pk.package_code === 'trial4' && pk.basic_total === 1 && pk.special_total === 3 && pk.basic_used === 1 && pk.price === 249000 && pk.expires_on === kst(3), pk)
  let pays = await paidOf(A.id)
  check('결제 2건 유지: 109,000 + 140,000', pays.map(p => p.total_amount).join() === '109000,140000', pays)

  // 차액 결제는 일반 결제 취소 불가 · 미결제 되돌리기·금액 수정 막힘
  r = await call('POST', `/api/payments/${pays[1].id}/void`)
  check('차액 결제 일반 취소 → 409', r.status === 409, r)
  r = await call('POST', `/api/trial/${p2.id}/unpay`)
  check('업그레이드 있으면 미결제 되돌리기 → 409', r.status === 409 && /업그레이드/.test(r.body?.error ?? ''), r)
  r = await call('PATCH', `/api/trial/${p2.id}`, { price: 200000 })
  check('업그레이드 있으면 금액 수정 → 409', r.status === 409, r)

  // 고객 원장·조회에 표시
  r = await call('GET', `/api/customers/${A.id}/ledger`)
  check('고객 원장: 차액 결제도 첫체험 결제로 표시', r.body.payments.find(p => p.id === pays[1].id)?.trial_package_id === p2.id, r.body?.payments)
  r = await call('GET', `/api/customers/${A.id}/trial`)
  check('조회에 업그레이드 내역', r.body.upgrades?.length === 1 && r.body.upgrades[0].from_code === 'trial2', r.body)
  const upId = r.body.upgrades[0].id

  // 재업그레이드 불가
  r = await call('POST', `/api/trial/${p2.id}/upgrade`, { to: 'trial4', other_method: 'card' })
  check('4회권은 다시 업그레이드 → 400', r.status === 400, r)

  // 업그레이드 취소 → 2회권으로 복원, 차액 결제 취소
  r = await call('POST', `/api/trial/upgrades/${upId}/cancel`)
  pk = await pkgOf(A.id)
  pays = await paidOf(A.id)
  check('업그레이드 취소 → 2회권·109,000·원래 유효기간 · 차액 결제 취소', r.status === 200 && pk.package_code === 'trial2' && pk.price === 109000 && pk.expires_on === p2.expires_on && pays.length === 1, [r, pk, pays])

  // 2. 완료 팝업 한 번에: 업그레이드 + 스페셜(하체) 차감 (package_id 없이 서버 배정)
  const resv = (await newResv(A.id, '010-9999-0081', '11:00')).body
  r = await call('POST', `/api/reservations/${resv.id}/complete`, {
    amount: 0, other_method: 'card',
    trials: [{ kind: 'special', care_name: '하체' }],
    trial_upgrade: { package_id: p2.id, to: 'trial4' },
  })
  pk = await pkgOf(A.id)
  pays = await paidOf(A.id)
  check('완료 + 업그레이드 → 200 · 차액 140,000 결제', r.status === 200 && r.body.trial_payments?.[0]?.total_amount === 140000, r)
  check('4회권 스페셜 1 차감 (서버 배정)', pk.package_code === 'trial4' && pk.special_used === 1 && pk.basic_used === 1, pk)
  check('결제: 109,000 + 140,000 + 시술 0원', pays.map(p => p.total_amount).join() === '109000,140000,0', pays)

  // 예약 되돌리면 차감만 복원 (업그레이드는 유지)
  r = await call('PUT', `/api/reservations/${resv.id}`, { status: 'scheduled' })
  pk = await pkgOf(A.id)
  check('예약 되돌리면 차감 복원 · 업그레이드 유지', r.status === 200 && pk.special_used === 0 && pk.package_code === 'trial4', [r, pk])

  // 3. 실패 시 전부 롤백 — 업그레이드 + 차감 불가능(베이직 이미 사용) → 업그레이드도 되돌림
  const B = await newCustomer('업그레이드B', '010-9999-0082')
  r = await call('POST', `/api/customers/${B.id}/trial`, { code: 'trial2', other_method: 'card' })
  const b2 = r.body.package
  await call('POST', `/api/trial/${b2.id}/use`, { kind: 'basic' })
  const resvB = (await newResv(B.id, '010-9999-0082', '13:00')).body
  r = await call('POST', `/api/reservations/${resvB.id}/complete`, {
    amount: 0, other_method: 'card', trials: [{ kind: 'basic' }], trial_upgrade: { package_id: b2.id, to: 'trial4' },
  })
  pk = await pkgOf(B.id)
  const bPays = await paidOf(B.id)
  const bResv = await sql(`select status from sh_shop_reservations where id = ${resvB.id}`)
  check('횟수 부족 → 실패 · 업그레이드·결제 롤백 · 예약 그대로', r.status >= 400 && pk.package_code === 'trial2' && bPays.length === 1 && bResv[0].status === 'scheduled', [r, pk, bPays, bResv])

  // 4. 첫체험 상품 예약 완료에서 2회권 구매 + 베이직 차감 한 번에
  const C = await newCustomer('업그레이드C', '010-9999-0083')
  const resvC = (await newResv(C.id, '010-9999-0083', '15:00', TRIAL)).body
  r = await call('POST', `/api/reservations/${resvC.id}/complete`, {
    amount: 0, other_method: 'transfer', trials: [{ kind: 'basic' }], trial_register: { codes: ['trial2'] },
  })
  pk = await pkgOf(C.id)
  const cPays = await paidOf(C.id)
  check('구매 + 차감 한 번에 → 200', r.status === 200, r)
  check('2회권 결제 109,000(예약 미연결) · 베이직 1 사용', pk?.package_code === 'trial2' && pk.basic_used === 1 && cPays.some(p => p.total_amount === 109000 && p.reservation_id === null), [pk, cPays])

  // 5. 미결제 2회권 업그레이드 → 금액만 249,000 (결제 없음), 완료에서 함께 결제
  const D = await newCustomer('업그레이드D', '010-9999-0084')
  r = await call('POST', `/api/customers/${D.id}/trial`, { code: 'trial2', pay_later: true })
  const d2 = r.body.package
  const resvD = (await newResv(D.id, '010-9999-0084', '17:00')).body
  r = await call('POST', `/api/reservations/${resvD.id}/complete`, {
    amount: 0, other_method: 'card', trials: [{ kind: 'special', care_name: '하체' }],
    trial_upgrade: { package_id: d2.id, to: 'trial4' }, trial_payment: { package_ids: [d2.id] },
  })
  pk = await pkgOf(D.id)
  const dPays = await paidOf(D.id)
  check('미결제 업그레이드 + 함께 결제 → 249,000 한 건', r.status === 200 && pk.package_code === 'trial4' && pk.payment_id && dPays.map(p => p.total_amount).join() === '249000,0', [r, pk, dPays])

  // 6. 다른 고객 패키지 업그레이드 요청 → 400
  r = await call('POST', `/api/reservations/${resvB.id}/complete`, { amount: 0, other_method: 'card', trial_upgrade: { package_id: d2.id, to: 'trial4' } })
  check('다른 고객 패키지 → 400', r.status === 400, r)
} finally {
  await cleanupTestData()
}
finish()
