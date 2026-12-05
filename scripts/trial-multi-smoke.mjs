// 첫체험권 종류별 여러 개 보유 점검 — 사용법: node scripts/trial-multi-smoke.mjs [baseUrl]
import { adminClient, check, cleanupTestData, finish, sql } from './smoke-lib.mjs'

const BASE = process.argv[2] || 'http://localhost:3210'
const call = await adminClient(BASE)
const day = new Date(Date.now() + 9 * 3600e3 + 24 * 86400e3).toISOString().slice(0, 10)
const PLASMA = { id: 6, name: '플라즈마 관리', price: 120000 }
const newResv = (cid, phone, time) => call('POST', '/api/reservations', {
  customer_name: '다중체험테스트', customer_phone: phone, customer_id: cid, product_id: PLASMA.id, product_name: PLASMA.name,
  duration_min: 60, start_at: `${day}T${time}:00+09:00`, price: PLASMA.price,
})
const newCustomer = async (name, phone) => (await call('POST', '/api/customers', { name, phone })).body
const paidOf = async cid => sql(`select id, reservation_id, total_amount, other_method from sh_shop_payments where customer_id = ${cid} and status = 'paid' order by id`)

await cleanupTestData()
try {
  // 1. 2회권 + 4회권 한 번에 (미결제) → 종류마다 별도 패키지
  const A = await newCustomer('다중체험A', '010-9999-0091')
  let r = await call('POST', `/api/customers/${A.id}/trial`, { codes: ['trial4', 'trial2'], pay_later: true })
  const [p2, p4] = r.body?.packages ?? []
  check('2회+4회 한 번에 등록 → 패키지 2개', r.status === 200 && r.body.packages.length === 2 && p2.package_code === 'trial2' && p4.package_code === 'trial4' && r.body.payments.length === 0, r)
  check('유효기간 각각 (2회 1개월 < 4회 3개월)', p2 && p4 && p2.expires_on < p4.expires_on, { p2: p2?.expires_on, p4: p4?.expires_on })

  r = await call('GET', `/api/customers/${A.id}/trial`)
  check('조회 → packages 2개', r.status === 200 && r.body.packages.length === 2, r)

  // 2. 같은 종류 다시 등록 → 409
  r = await call('POST', `/api/customers/${A.id}/trial`, { code: 'trial2', pay_later: true })
  check('같은 첫체험 재등록 → 409', r.status === 409 && /같은 첫체험/.test(r.body?.error ?? ''), r)
  r = await call('POST', `/api/customers/${A.id}/trial`, { codes: ['trial2', 'trial2'], pay_later: true })
  check('같은 종류 중복 선택 → 400', r.status === 400, r)

  // 3. 예약 배지 합산
  const resv = (await newResv(A.id, '010-9999-0091', '11:00')).body
  r = await call('GET', `/api/reservations?from=${day}T00:00:00%2B09:00&to=${day}T23:59:59%2B09:00`)
  const row = (Array.isArray(r.body) ? r.body : r.body?.reservations ?? []).find(x => x.id === resv.id)
  check('예약 배지 B2·S4 · 미결제', row?.trial?.label === '첫체험 B2·S4' && row.trial.unpaid === true, row?.trial ?? r)

  // 4. 완료 — 4회권 스페셜 차감 + 미결제 2개 함께 결제
  r = await call('POST', `/api/reservations/${resv.id}/complete`, {
    amount: 0, other_method: 'card',
    trial: { package_id: p4.id, kind: 'special', care_name: '플라즈마' },
    trial_payment: { package_ids: [p2.id, p4.id] },
  })
  const pays = await paidOf(A.id)
  check('완료 200 · 첫체험 결제 2건', r.status === 200 && r.body.trial_payments?.length === 2, r)
  check('결제: 109,000 + 249,000 (예약 미연결) + 시술 0원', pays.length === 3 && pays.filter(p => p.reservation_id === null).map(p => p.total_amount).sort().join() === '109000,249000', pays)
  const pk = await sql(`select package_code, special_used, payment_id from sh_shop_trial_packages where customer_id = ${A.id} order by package_code`)
  check('4회권에서 스페셜 1회 차감 · 둘 다 결제 연결', pk[0].special_used === 0 && pk[1].special_used === 1 && pk.every(p => p.payment_id), pk)

  // 5. 이미 2회권 있는 고객 → 4회권 추가 등록(즉시 결제)
  const B = await newCustomer('다중체험B', '010-9999-0092')
  await call('POST', `/api/customers/${B.id}/trial`, { code: 'trial2', other_method: 'card' })
  r = await call('POST', `/api/customers/${B.id}/trial`, { codes: ['trial4'], other_method: 'cash' })
  check('기존 2회권 + 4회권 추가 등록', r.status === 200 && r.body.package.package_code === 'trial4' && r.body.payment?.total_amount === 249000, r)

  // 6. 여러 개 등록 중 하나가 중복이면 전체 롤백
  const C = await newCustomer('다중체험C', '010-9999-0093')
  await call('POST', `/api/customers/${C.id}/trial`, { code: 'trial4', pay_later: true })
  r = await call('POST', `/api/customers/${C.id}/trial`, { codes: ['trial2', 'trial4'], other_method: 'card' })
  const cPk = await sql(`select package_code, status from sh_shop_trial_packages where customer_id = ${C.id} order by id`)
  const cPay = await paidOf(C.id)
  check('중복 포함 등록 → 409 · 앞서 등록한 2회권 취소 · 결제 없음', r.status === 409 && cPk.filter(p => p.status === 'active').length === 1 && cPay.length === 0, { r, cPk, cPay })

  // 7. 여러 개 등록 시 금액 지정 불가
  const D = await newCustomer('다중체험D', '010-9999-0094')
  r = await call('POST', `/api/customers/${D.id}/trial`, { codes: ['trial2', 'trial4'], price: 1000, pay_later: true })
  check('여러 개 + 금액 지정 → 400', r.status === 400, r)

  // 8. 한 번에 2개 사용 (시술 2개 동시) — 2회권 베이직 + 4회권 스페셜
  const E = await newCustomer('다중체험E', '010-9999-0095')
  r = await call('POST', `/api/customers/${E.id}/trial`, { codes: ['trial2', 'trial4'], other_method: 'card' })
  const [e2, e4] = r.body?.packages ?? []
  const resvE = (await newResv(E.id, '010-9999-0095', '13:00')).body
  r = await call('POST', `/api/reservations/${resvE.id}/complete`, {
    amount: 0, trials: [{ package_id: e2.id, kind: 'basic' }, { package_id: e4.id, kind: 'special', care_name: '상체' }],
  })
  const ePk = async () => sql(`select package_code, basic_used, special_used from sh_shop_trial_packages where customer_id = ${E.id} order by package_code`)
  let ep = await ePk()
  check('2개 동시 사용 → 200 · trial_uses 2건', r.status === 200 && r.body.trial_uses?.length === 2, r)
  check('2회권 베이직 1 + 4회권 스페셜 1 차감', ep[0].basic_used === 1 && ep[1].special_used === 1, ep)
  const hist = await sql(`select description from sh_shop_reservation_history where reservation_id = ${resvE.id} and action = 'completed'`)
  check('예약 이력에 두 사용 모두 기록', /베이직, 스페셜 - 상체 차감/.test(hist[0]?.description ?? ''), hist)

  // 완료 → 예약 되돌리면 2개 모두 복원
  r = await call('PUT', `/api/reservations/${resvE.id}`, { status: 'scheduled' })
  ep = await ePk()
  check('예약 되돌리면 2개 모두 복원', r.status === 200 && ep.every(p => p.basic_used === 0 && p.special_used === 0), [r, ep])

  // 3개 이상 → 400
  r = await call('POST', `/api/reservations/${resvE.id}/complete`, {
    amount: 0, trials: [{ package_id: e4.id, kind: 'special', care_name: '상체' }, { package_id: e4.id, kind: 'special', care_name: '하체' }, { package_id: e4.id, kind: 'special', care_name: '플라즈마' }],
  })
  check('3개 동시 → 400', r.status === 400, r)

  // 같은 패키지 베이직 2번 (1회뿐) → 두 번째 실패 → 첫 번째 차감도 되돌림
  r = await call('POST', `/api/reservations/${resvE.id}/complete`, {
    amount: 0, trials: [{ package_id: e2.id, kind: 'basic' }, { package_id: e2.id, kind: 'basic' }],
  })
  ep = await ePk()
  const eResv = await sql(`select status from sh_shop_reservations where id = ${resvE.id}`)
  check('횟수 부족 → 실패 · 차감 전부 롤백 · 예약 상태 유지', r.status >= 400 && ep[0].basic_used === 0 && eResv[0]?.status === 'scheduled', [r, ep, eResv])

  // 같은 패키지 스페셜 2개 → 성공
  r = await call('POST', `/api/reservations/${resvE.id}/complete`, {
    amount: 0, trials: [{ package_id: e4.id, kind: 'special', care_name: '상체' }, { package_id: e4.id, kind: 'special', care_name: '하체' }],
  })
  ep = await ePk()
  check('4회권 스페셜 2개 동시 → 2회 차감', r.status === 200 && ep[1].special_used === 2, [r, ep])
} finally {
  await cleanupTestData()
}
finish()
