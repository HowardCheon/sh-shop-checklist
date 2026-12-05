import { BookingError } from './errors'

export type TrialCode = 'trial2' | 'trial4'
export type TrialKind = 'basic' | 'special'

/** 첫체험 패키지 (홈페이지 오픈 이벤트 기준) */
export const TRIAL_PACKAGES: Record<TrialCode, { label: string; price: number; basic: number; special: number; months: number }> = {
  trial2: { label: '첫체험 2회', price: 109000, basic: 1, special: 1, months: 1 },
  trial4: { label: '첫체험 4회', price: 249000, basic: 1, special: 3, months: 3 },
}

/** 시술 완료 한 번에 차감할 수 있는 첫체험 최대 개수 (시술 2개 동시) */
export const MAX_TRIAL_USES = 2

export const SPECIAL_CARES =['플라즈마', '로즈 해독', '상체', '하체'] as const

export interface TrialPackageRow {
  id: number
  customer_id: number | null
  package_code: string
  basic_total: number
  special_total: number
  basic_used: number
  special_used: number
  price: number
  payment_id: number | null
  expires_on: string
  status: 'active' | 'cancelled'
  created_at: string
  cancelled_at: string | null
}

export interface TrialUseRow {
  id: number
  package_id: number
  kind: TrialKind
  care_name: string | null
  status: 'used' | 'cancelled'
  memo: string | null
  created_at: string
  cancelled_at: string | null
}

export interface TrialUpgradeRow {
  id: number
  package_id: number
  from_code: string
  to_code: string
  from_price: number
  to_price: number
  payment_id: number | null
  status: 'active' | 'cancelled'
  created_at: string
}

export function trialPackage(code: unknown) {
  if (typeof code !== 'string' || !Object.hasOwn(TRIAL_PACKAGES, code)) {
    throw new BookingError('INVALID_INPUT', '첫체험 패키지 종류가 올바르지 않습니다.')
  }
  return { code: code as TrialCode, ...TRIAL_PACKAGES[code as TrialCode] }
}

/** 한 번에 등록할 패키지 목록 검증 — 종류별 1개, 표준 순서로 정렬 */
export function trialCodes(codes: unknown): TrialCode[] {
  const list = Array.isArray(codes) ? codes : [codes]
  if (list.length === 0) throw new BookingError('INVALID_INPUT', '첫체험 패키지 종류가 올바르지 않습니다.')
  const picked = list.map(c => trialPackage(c).code)
  if (new Set(picked).size !== picked.length) throw new BookingError('INVALID_INPUT', '같은 첫체험 패키지를 중복 선택했습니다.')
  return (Object.keys(TRIAL_PACKAGES) as TrialCode[]).filter(c => picked.includes(c))
}

/** package_code → 표시 이름 */
export const trialCodeLabel = (code: string) =>
  Object.hasOwn(TRIAL_PACKAGES, code) ? TRIAL_PACKAGES[code as TrialCode].label : code

export function validateUse(kind: unknown, careName: unknown): { kind: TrialKind; careName: string | null } {
  if (kind === 'basic') return { kind, careName: null }
  if (kind !== 'special') throw new BookingError('INVALID_INPUT', '사용 종류가 올바르지 않습니다.')
  if (typeof careName !== 'string' || !(SPECIAL_CARES as readonly string[]).includes(careName)) {
    throw new BookingError('INVALID_INPUT', '스페셜 케어 시술을 선택하세요.')
  }
  return { kind, careName }
}

/** 남은 횟수·만료 판정 — today, expires_on 은 'YYYY-MM-DD' (만료일 당일까지 유효) */
export function trialStatus(
  pkg: Pick<TrialPackageRow, 'basic_total' | 'special_total' | 'basic_used' | 'special_used' | 'expires_on'>,
  today: string,
) {
  const basicLeft = pkg.basic_total - pkg.basic_used
  const specialLeft = pkg.special_total - pkg.special_used
  const daysLeft = Math.round((Date.parse(pkg.expires_on) - Date.parse(today)) / 86400e3)
  return { basicLeft, specialLeft, daysLeft, expired: daysLeft < 0, done: basicLeft + specialLeft === 0 }
}

export const kstToday = (now = Date.now()) => new Date(now + 9 * 3600e3).toISOString().slice(0, 10)

/** 미결제 — 결제가 연결되지 않았고 받을 금액이 있음 (등록 후 나중에 결제) */
export const isTrialUnpaid = (pkg: Partial<Pick<TrialPackageRow, 'price' | 'payment_id'>>) =>
  pkg.payment_id == null && (pkg.price ?? 0) > 0

/** 예약 리스트 배지 — 남은 횟수 없으면 null (단 미결제면 '첫체험 미결제'로 남김) */
export function trialBadge(
  pkg: Pick<TrialPackageRow, 'basic_total' | 'special_total' | 'basic_used' | 'special_used' | 'expires_on'> & Partial<Pick<TrialPackageRow, 'price' | 'payment_id'>>,
  today: string,
) {
  const st = trialStatus(pkg, today)
  const unpaid = isTrialUnpaid(pkg)
  if (st.done && !unpaid) return null
  return { label: st.done ? '첫체험 미결제' : `첫체험 B${st.basicLeft}·S${st.specialLeft}`, expired: st.expired, unpaid }
}

const CARE_KEYWORDS: [string, string][] = [['플라즈마', '플라즈마'], ['로즈', '로즈 해독'], ['상체', '상체'], ['하체', '하체']]

/** 첫체험 상품 예약인지 (상품명에 '첫체험') */
export const isTrialProduct = (productName: string | null) => !!productName?.includes('첫체험')

/** 예약 시술명으로 첫체험 차감 기본 선택 추정 — 첫체험 상품은 베이직 */
export function defaultTrialChoice(productName: string | null): { kind: 'basic' } | { kind: 'special'; care: string } | null {
  if (!productName) return null
  if (productName.includes('베이직')) return { kind: 'basic' }
  const hit = CARE_KEYWORDS.find(([k]) => productName.includes(k))
  if (hit) return { kind: 'special', care: hit[1] }
  return isTrialProduct(productName) ? { kind: 'basic' } : null
}

/** 업그레이드 경로 (하위 → 상위) */
export const TRIAL_UPGRADES: Partial<Record<TrialCode, TrialCode>> = { trial2: 'trial4' }

type UpgradePkg = Pick<TrialPackageRow, 'id' | 'package_code' | 'price' | 'payment_id'>

/** 패키지 업그레이드 안내 — 상위 종류를 이미 갖고 있으면 null.
    due: 지금 받을 차액(결제된 패키지만, 새 금액 - 현재 금액). 미결제 패키지는 금액만 바뀌고 나중에 전체 결제 */
export function trialUpgradeOption(pkg: UpgradePkg, ownedCodes: Iterable<string>) {
  const to = Object.hasOwn(TRIAL_UPGRADES, pkg.package_code) ? TRIAL_UPGRADES[pkg.package_code as TrialCode] : undefined
  if (!to || [...ownedCodes].includes(to)) return null
  const def = TRIAL_PACKAGES[to]
  const unpaid = isTrialUnpaid(pkg)
  return { to, label: def.label, price: def.price, due: unpaid ? 0 : Math.max(def.price - pkg.price, 0), unpaid }
}

/** 완료 팝업 미리보기 — 이번에 등록·업그레이드할 것을 반영한 패키지 목록 (새 패키지 id 는 음수) */
export function plannedTrialPackages<T extends StatusPkg & Pick<TrialPackageRow, 'id' | 'package_code' | 'price' | 'payment_id'>>(
  pkgs: T[], plan: { register: TrialCode[]; upgrade: { package_id: number; to: TrialCode } | null }, today: string,
): (StatusPkg & Pick<TrialPackageRow, 'id' | 'package_code' | 'price' | 'payment_id'>)[] {
  const addMonths = (months: number) => { // DB(make_interval)처럼 말일 넘으면 그 달 말일
    const [y, m, d] = today.split('-').map(Number)
    const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate()
    return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10)
  }
  const cur = pkgs.map(p => {
    if (plan.upgrade?.package_id !== p.id) return p
    const def = TRIAL_PACKAGES[plan.upgrade.to]
    return { ...p, package_code: plan.upgrade.to, basic_total: def.basic, special_total: def.special, expires_on: addMonths(def.months) }
  })
  const added = plan.register.map((code, i) => {
    const def = TRIAL_PACKAGES[code]
    return { id: -(i + 1), package_code: code, price: def.price, payment_id: -1, basic_total: def.basic, special_total: def.special, basic_used: 0, special_used: 0, expires_on: addMonths(def.months) }
  })
  return [...cur, ...added]
}

type StatusPkg = Pick<TrialPackageRow, 'basic_total' | 'special_total' | 'basic_used' | 'special_used' | 'expires_on'>

/** 여러 패키지 합계 — 남은 횟수 합, 만료는 남은 횟수가 있는 패키지가 모두 만료일 때 */
export function trialStatusMany(pkgs: StatusPkg[], today: string) {
  const sts = pkgs.map(p => trialStatus(p, today))
  const live = sts.filter(s => !s.done)
  return {
    basicLeft: sts.reduce((n, s) => n + s.basicLeft, 0),
    specialLeft: sts.reduce((n, s) => n + s.specialLeft, 0),
    expired: live.length > 0 && live.every(s => s.expired),
    done: live.length === 0,
  }
}

/** 차감할 패키지 고르기 — 그 종류가 남은 것 중 만료 안 된 것 우선, 만료일 빠른 순 */
export function pickTrialPackage<T extends StatusPkg>(pkgs: T[], kind: TrialKind, today: string): T | null {
  const left = (p: T) => (kind === 'basic' ? p.basic_total - p.basic_used : p.special_total - p.special_used)
  const cands = pkgs.filter(p => left(p) > 0)
  cands.sort((a, b) => Number(trialStatus(a, today).expired) - Number(trialStatus(b, today).expired) || a.expires_on.localeCompare(b.expires_on))
  return cands[0] ?? null
}

/** 한 번에 여러 개 차감 — 사용마다 차감할 패키지 배정 (앞 사용분을 빼고 다음 것 고름). 남은 횟수가 모자라면 그 자리는 null */
export function allocateTrialUses<T extends StatusPkg>(pkgs: T[], kinds: TrialKind[], today: string): (T | null)[] {
  const sim = pkgs.map(p => ({ ...p, _src: p }))
  return kinds.map(kind => {
    const p = pickTrialPackage(sim, kind, today)
    if (!p) return null
    if (kind === 'basic') p.basic_used++
    else p.special_used++
    return p._src
  })
}

/** 예약 배지 (패키지 여러 개 합산) — 남은 횟수 없고 미결제도 없으면 null */
export function trialBadgeMany(pkgs: (StatusPkg & Partial<Pick<TrialPackageRow, 'price' | 'payment_id'>>)[], today: string) {
  if (pkgs.length === 0) return null
  const st = trialStatusMany(pkgs, today)
  const unpaid = pkgs.some(p => isTrialUnpaid(p))
  if (st.done && !unpaid) return null
  return { label: st.done ? '첫체험 미결제' : `첫체험 B${st.basicLeft}·S${st.specialLeft}`, expired: st.expired, unpaid }
}
