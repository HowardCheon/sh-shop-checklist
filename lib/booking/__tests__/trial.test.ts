import { describe, expect, it } from 'vitest'
import { allocateTrialUses, defaultTrialChoice, isTrialProduct, plannedTrialPackages, trialUpgradeOption, isTrialUnpaid, kstToday, pickTrialPackage, trialBadge, trialBadgeMany, trialCodeLabel, trialCodes, trialPackage, trialStatus, trialStatusMany, validateUse } from '../trial'

const pkg = { basic_total: 1, special_total: 3, basic_used: 0, special_used: 1, expires_on: '2026-11-06' }

describe('trialPackage', () => {
  it('코드별 구성·가격', () => {
    expect(trialPackage('trial2')).toMatchObject({ code: 'trial2', price: 109000, basic: 1, special: 1, months: 1 })
    expect(trialPackage('trial4')).toMatchObject({ code: 'trial4', price: 249000, basic: 1, special: 3, months: 3 })
  })
  it('잘못된 코드는 INVALID_INPUT', () => {
    for (const c of ['trial3', 'toString', '', null, 4]) expect(() => trialPackage(c)).toThrow(/패키지/)
  })
})

describe('trialCodes', () => {
  it('단일·여러 개 → 표준 순서', () => {
    expect(trialCodes('trial2')).toEqual(['trial2'])
    expect(trialCodes(['trial4', 'trial2'])).toEqual(['trial2', 'trial4'])
  })
  it('빈 목록·같은 종류 중복·잘못된 코드는 오류', () => {
    expect(() => trialCodes([])).toThrow(/패키지/)
    expect(() => trialCodes(['trial2', 'trial2'])).toThrow(/중복/)
    expect(() => trialCodes(['trial2', 'x'])).toThrow(/패키지/)
  })
  it('trialCodeLabel', () => {
    expect(trialCodeLabel('trial4')).toBe('첫체험 4회')
    expect(trialCodeLabel('old')).toBe('old')
  })
})

describe('여러 패키지', () => {
  const t2 = { id: 1, basic_total: 1, special_total: 1, basic_used: 0, special_used: 1, expires_on: '2026-12-01' }
  const t4 = { id: 2, basic_total: 1, special_total: 3, basic_used: 0, special_used: 0, expires_on: '2027-02-01' }
  it('남은 횟수 합산', () => {
    expect(trialStatusMany([t2, t4], '2026-11-27')).toMatchObject({ basicLeft: 2, specialLeft: 3, expired: false, done: false })
  })
  it('차감 패키지 — 만료일 빠른 것 우선, 그 종류가 남은 것만', () => {
    expect(pickTrialPackage([t4, t2], 'basic', '2026-11-27')?.id).toBe(1)
    expect(pickTrialPackage([t4, t2], 'special', '2026-11-27')?.id).toBe(2)
  })
  it('만료된 패키지는 뒤로', () => {
    expect(pickTrialPackage([t2, t4], 'basic', '2026-12-10')?.id).toBe(2)
    expect(pickTrialPackage([t2], 'basic', '2026-12-10')?.id).toBe(1)
  })
  it('한 번에 여러 개 차감 — 앞 사용분 빼고 배정, 모자라면 null', () => {
    expect(allocateTrialUses([t4, t2], ['basic', 'basic'], '2026-11-27').map(p => p?.id)).toEqual([1, 2])
    expect(allocateTrialUses([t4, t2], ['basic', 'special'], '2026-11-27').map(p => p?.id)).toEqual([1, 2])
    expect(allocateTrialUses([t2], ['basic', 'basic'], '2026-11-27').map(p => p?.id ?? null)).toEqual([1, null])
    expect(t2.basic_used).toBe(0) // 원본 불변
  })
  it('배지 합산 · 미결제 하나라도 있으면 표시', () => {
    expect(trialBadgeMany([t2, t4], '2026-11-27')).toEqual({ label: '첫체험 B2·S3', expired: false, unpaid: false })
    expect(trialBadgeMany([{ ...t2, price: 99000, payment_id: null }, { ...t4, price: 219000, payment_id: 3 }], '2026-11-27')?.unpaid).toBe(true)
    expect(trialBadgeMany([], '2026-11-27')).toBeNull()
  })
})

describe('validateUse', () => {
  it('베이직은 시술명 무시', () => {
    expect(validateUse('basic', '플라즈마')).toEqual({ kind: 'basic', careName: null })
  })
  it('스페셜은 4종 중 하나 필수', () => {
    expect(validateUse('special', '로즈 해독')).toEqual({ kind: 'special', careName: '로즈 해독' })
    expect(() => validateUse('special', null)).toThrow()
    expect(() => validateUse('special', '전신관리')).toThrow()
  })
  it('알 수 없는 종류', () => {
    expect(() => validateUse('premium', null)).toThrow()
  })
})

describe('trialStatus', () => {
  it('남은 횟수·D-day', () => {
    expect(trialStatus(pkg, '2026-10-06')).toEqual({ basicLeft: 1, specialLeft: 2, daysLeft: 31, expired: false, done: false })
  })
  it('만료일 당일은 유효, 다음날 만료', () => {
    expect(trialStatus(pkg, '2026-11-06')).toMatchObject({ daysLeft: 0, expired: false })
    expect(trialStatus(pkg, '2026-11-07')).toMatchObject({ daysLeft: -1, expired: true })
  })
  it('모두 사용하면 done', () => {
    expect(trialStatus({ ...pkg, basic_used: 1, special_used: 3 }, '2026-10-06').done).toBe(true)
  })
})

describe('kstToday', () => {
  it('UTC 15시 이후는 KST 다음날', () => {
    expect(kstToday(Date.parse('2026-10-06T15:30:00Z'))).toBe('2026-10-07')
    expect(kstToday(Date.parse('2026-10-06T14:59:00Z'))).toBe('2026-10-06')
  })
})

describe('trialBadge', () => {
  it('남은 횟수 표시', () => {
    expect(trialBadge({ basic_total: 1, special_total: 3, basic_used: 0, special_used: 1, expires_on: '2026-12-01' }, '2026-10-06')).toEqual({ label: '첫체험 B1·S2', expired: false, unpaid: false })
  })
  it('만료 표시', () => {
    expect(trialBadge({ basic_total: 1, special_total: 1, basic_used: 1, special_used: 0, expires_on: '2026-10-01' }, '2026-10-06')).toEqual({ label: '첫체험 B0·S1', expired: true, unpaid: false })
  })
  it('남은 횟수 없으면 null', () => {
    expect(trialBadge({ basic_total: 1, special_total: 1, basic_used: 1, special_used: 1, expires_on: '2026-12-01' }, '2026-10-06')).toBeNull()
  })
  it('미결제 표시 — 횟수를 다 써도 미결제면 남김', () => {
    const base = { basic_total: 1, special_total: 1, basic_used: 0, special_used: 1, expires_on: '2026-12-01', price: 99000, payment_id: null }
    expect(trialBadge(base, '2026-10-06')).toEqual({ label: '첫체험 B1·S0', expired: false, unpaid: true })
    expect(trialBadge({ ...base, basic_used: 1 }, '2026-10-06')).toEqual({ label: '첫체험 미결제', expired: false, unpaid: true })
    expect(trialBadge({ ...base, basic_used: 1, payment_id: 7 }, '2026-10-06')).toBeNull()
  })
})

describe('isTrialUnpaid', () => {
  it('결제 연결 없고 금액 있을 때만', () => {
    expect(isTrialUnpaid({ price: 99000, payment_id: null })).toBe(true)
    expect(isTrialUnpaid({ price: 99000, payment_id: 3 })).toBe(false)
    expect(isTrialUnpaid({ price: 0, payment_id: null })).toBe(false)
  })
})

describe('defaultTrialChoice', () => {
  it('시술명으로 추정', () => {
    expect(defaultTrialChoice('베이직 피부관리')).toEqual({ kind: 'basic' })
    expect(defaultTrialChoice('플라즈마 관리')).toEqual({ kind: 'special', care: '플라즈마' })
    expect(defaultTrialChoice('로즈 해독 케어')).toEqual({ kind: 'special', care: '로즈 해독' })
    expect(defaultTrialChoice('상체관리')).toEqual({ kind: 'special', care: '상체' })
    expect(defaultTrialChoice('하체관리')).toEqual({ kind: 'special', care: '하체' })
    expect(defaultTrialChoice('전신관리')).toBeNull()
    expect(defaultTrialChoice(null)).toBeNull()
  })
})

describe('첫체험 상품', () => {
  it('첫체험 상품은 베이직 차감 기본', () => {
    expect(isTrialProduct('첫체험(스톤 등 근막 순환케어)')).toBe(true)
    expect(isTrialProduct('하체관리')).toBe(false)
    expect(defaultTrialChoice('첫체험(스톤 등 근막 순환케어)')).toEqual({ kind: 'basic' })
    expect(defaultTrialChoice('첫체험(베이직)')).toEqual({ kind: 'basic' })
  })
})

describe('trialUpgradeOption', () => {
  const t2 = { id: 1, package_code: 'trial2', price: 109000, payment_id: 10 }
  it('결제된 2회권 → 4회권 차액', () => {
    expect(trialUpgradeOption(t2, ['trial2'])).toMatchObject({ to: 'trial4', price: 249000, due: 140000, unpaid: false })
  })
  it('할인가로 산 2회권이면 차액도 그만큼', () => {
    expect(trialUpgradeOption({ ...t2, price: 99000 }, ['trial2'])?.due).toBe(150000)
  })
  it('미결제 2회권 → 지금 받을 차액 없음', () => {
    expect(trialUpgradeOption({ ...t2, payment_id: null }, ['trial2'])).toMatchObject({ due: 0, unpaid: true })
  })
  it('4회권이 이미 있거나 최상위면 null', () => {
    expect(trialUpgradeOption(t2, ['trial2', 'trial4'])).toBeNull()
    expect(trialUpgradeOption({ ...t2, package_code: 'trial4' }, ['trial4'])).toBeNull()
  })
})

describe('plannedTrialPackages', () => {
  const t2 = { id: 7, package_code: 'trial2', price: 109000, payment_id: 1, basic_total: 1, special_total: 1, basic_used: 1, special_used: 0, expires_on: '2027-01-02' }
  it('업그레이드 반영 — 사용 기록 유지, 유효기간 오늘 기준', () => {
    const [p] = plannedTrialPackages([t2], { register: [], upgrade: { package_id: 7, to: 'trial4' } }, '2026-12-05')
    expect(p).toMatchObject({ id: 7, package_code: 'trial4', basic_total: 1, special_total: 3, basic_used: 1, expires_on: '2027-03-05' })
  })
  it('새 등록은 음수 id', () => {
    const r = plannedTrialPackages([], { register: ['trial2'], upgrade: null }, '2027-01-31')
    expect(r).toEqual([expect.objectContaining({ id: -1, package_code: 'trial2', basic_total: 1, special_total: 1, expires_on: '2027-02-28' })])
  })
})
