'use client'

import { useCallback, useEffect, useState } from 'react'
import { splitDeduction } from '@/lib/booking/prepaid'
import { TRIAL_PACKAGES, SPECIAL_CARES, trialCodeLabel, isTrialUnpaid, kstToday, trialStatus, trialUpgradeOption, type TrialCode, type TrialPackageRow, type TrialUpgradeRow, type TrialUseRow } from '@/lib/booking/trial'
import { fmtDate, fmtPrice } from '../customer-utils'

type Method = 'card' | 'cash' | 'transfer'
const METHODS: { value: Method; label: string }[] = [
  { value: 'card', label: '카드' },
  { value: 'cash', label: '현금' },
  { value: 'transfer', label: '계좌이체' },
]
const CODES = Object.keys(TRIAL_PACKAGES) as TrialCode[]

const dots = (used: number, total: number) => '●'.repeat(used) + '○'.repeat(total - used)

type PayInput = { usePrepaid: boolean; method: Method }

/* ── 첫체험 패키지: 등록(지금 결제 또는 나중에 결제) / 결제 / 사용 / 사용 취소 / 등록 취소 ── */
export default function TrialPanel({ customerId, refreshKey, onChanged }: { customerId: number; refreshKey: number; onChanged: () => void }) {
  const [pkgs, setPkgs] = useState<TrialPackageRow[]>([])
  const [uses, setUses] = useState<TrialUseRow[]>([])
  const [upgrades, setUpgrades] = useState<TrialUpgradeRow[]>([])
  const [balance, setBalance] = useState({ cash: 0, bonus: 0 })
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')
  // 등록 — 아직 없는 종류를 여러 개 골라 한 번에 (종류마다 별도 패키지)
  const [reg, setReg] = useState<{ codes: TrialCode[]; payNow: boolean; usePrepaid: boolean; method: Method; price: string; editPrice: boolean } | null>(null)

  const reload = useCallback(async () => {
    const res = await fetch(`/api/customers/${customerId}/trial`)
    if (!res.ok) return
    const data = await res.json()
    setPkgs(data.packages)
    setUses(data.uses)
    setUpgrades(data.upgrades ?? [])
    setBalance({ cash: data.balance.prepaid_cash, bonus: data.balance.prepaid_bonus })
    setLoaded(true)
  }, [customerId])

  useEffect(() => { reload() }, [reload, refreshKey])

  const post = async (key: string, url: string, body: object = {}, method: 'POST' | 'PATCH' = 'POST') => {
    setBusy(key); setErr('')
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErr(data.error ?? '처리에 실패했습니다')
        await reload() // 다른 기기·탭에서 바뀐 상태 반영
        return false
      }
      await reload()
      onChanged()
      return true
    } catch {
      setErr('네트워크 오류입니다. 다시 시도하세요')
      return false
    } finally {
      setBusy(null)
    }
  }

  const toggleCode = async (code: TrialCode) => {
    const cur = reg?.codes ?? []
    const codes = cur.includes(code) ? cur.filter(c => c !== code) : CODES.filter(c => c === code || cur.includes(c))
    if (codes.length === 0) { setReg(null); return }
    if (!reg) await reload() // 선불 잔액 최신화
    const sum = codes.reduce((n, c) => n + TRIAL_PACKAGES[c].price, 0)
    setReg(r => ({ payNow: false, usePrepaid: false, method: 'card', ...r, codes, price: String(sum), editPrice: false }))
  }

  if (!loaded) return null

  const hasBalance = balance.cash + balance.bonus > 0
  const inp = "w-full text-sm rounded-xl border border-gray-200 px-3 py-2 outline-none bg-white focus:border-brand-300"
  const chip = (on: boolean) => `px-2.5 py-1 rounded-full text-xs font-600 border ${on ? 'bg-brand-500 border-brand-500 text-white' : 'bg-white border-brand-100 text-brand-600'}`

  /** 선불 사용 + 부족분 결제수단 입력 (등록 시 지금 결제 / 미결제 결제하기 공용) */
  const payFields = (input: PayInput, set: (v: PayInput) => void, price: number) => {
    const usePrepaid = input.usePrepaid && hasBalance
    const split = usePrepaid ? splitDeduction(price, balance.cash, balance.bonus) : { cash: 0, bonus: 0, other: price }
    return (
      <>
        {hasBalance && (
          <label className="flex items-center gap-2 text-xs text-gray-600">
            <input type="checkbox" checked={input.usePrepaid} onChange={e => set({ ...input, usePrepaid: e.target.checked })} />
            선불 사용 (잔액 {fmtPrice(balance.cash + balance.bonus)})
          </label>
        )}
        {usePrepaid && <p className="text-[11px] text-gray-500">선불 차감 실제 {fmtPrice(split.cash)} · 보너스 {fmtPrice(split.bonus)}</p>}
        {split.other > 0 && (
          <div>
            <p className="text-[11px] text-gray-500 mb-1">{usePrepaid ? '부족분' : '결제'} {fmtPrice(split.other)} 결제수단</p>
            <div className="flex gap-1.5">
              {METHODS.map(m => (
                <button key={m.value} type="button" onClick={() => set({ ...input, method: m.value })} className={chip(input.method === m.value)}>{m.label}</button>
              ))}
            </div>
          </div>
        )}
      </>
    )
  }
  const payBody = (input: PayInput, price: number) => {
    const usePrepaid = input.usePrepaid && hasBalance
    const split = usePrepaid ? splitDeduction(price, balance.cash, balance.bonus) : { cash: 0, bonus: 0, other: price }
    return { use_prepaid: usePrepaid, other_method: split.other > 0 ? input.method : null }
  }

  /* 등록 — 아직 없는 종류 선택(여러 개) → 결제 입력 → 등록 */
  const owned = new Set(pkgs.map(p => p.package_code))
  const availCodes = CODES.filter(c => !owned.has(c))
  const regLabel = reg ? reg.codes.map(c => TRIAL_PACKAGES[c].label).join(' + ') : ''
  const multi = (reg?.codes.length ?? 0) > 1
  const price = reg ? Number(reg.price) : 0
  const priceValid = reg?.price !== '' && Number.isInteger(price) && price >= 0

  const handleRegister = async () => {
    if (!reg) return
    if (!priceValid) { setErr('금액을 0원 이상으로 입력하세요'); return }
    const ok = await post('register', `/api/customers/${customerId}/trial`, reg.payNow
      ? { codes: reg.codes, ...(multi ? {} : { price }), ...payBody(reg, price) }
      : { codes: reg.codes, ...(multi ? {} : { price }), pay_later: true })
    if (ok) setReg(null)
  }

  const registerBox = availCodes.length === 0 ? null : (
    <div className={pkgs.length > 0 ? 'mt-3 pt-3 border-t border-brand-100' : ''}>
      <div className="flex items-center justify-between">
        <p className="text-xs font-700 text-gray-400">{pkgs.length > 0 ? '첫체험 추가 등록' : '첫체험 패키지'}{availCodes.length > 1 && <span className="font-normal"> · 여러 개 선택 가능</span>}</p>
        {pkgs.length === 0 && <span className="text-[10px] font-700 px-2 py-0.5 rounded-full bg-gray-100 text-gray-400">미등록</span>}
      </div>
      <div className="flex gap-1.5 mt-2">
        {availCodes.map(code => {
          const d = TRIAL_PACKAGES[code]
          const on = !!reg?.codes.includes(code)
          return (
            <button key={code} onClick={() => toggleCode(code)} disabled={busy !== null} aria-pressed={on}
              className={`flex-1 py-1.5 rounded-lg text-xs font-600 border disabled:opacity-40 ${on ? 'bg-brand-500 border-brand-500 text-white' : 'text-brand-600 bg-brand-50 border-brand-100'}`}>
              {on ? '✓ ' : ''}{d.basic + d.special}회 {fmtPrice(d.price)}
              <span className={`block text-[9px] ${on ? 'text-white/80' : 'text-brand-400'}`}>베이직 {d.basic} + 스페셜 {d.special} · {d.months}개월</span>
            </button>
          )
        })}
      </div>

      {reg && (
        <div className="mt-2 space-y-2 rounded-xl bg-gray-50 p-2">
          {/* 금액을 누르면 수정 */}
          {multi ? (
            <div className="flex items-center justify-between text-xs text-gray-600">
              <span>결제 금액 (종류마다 따로 등록·결제)</span>
              <span className="font-700 text-brand-700">{fmtPrice(price)}</span>
            </div>
          ) : reg.editPrice ? (
            <input type="number" inputMode="numeric" autoFocus className={inp} value={reg.price}
              onChange={e => setReg({ ...reg, price: e.target.value })} onBlur={() => setReg({ ...reg, editPrice: false })} />
          ) : (
            <button type="button" onClick={() => setReg({ ...reg, editPrice: true })} className="w-full flex items-center justify-between text-xs text-gray-600">
              <span>결제 금액</span>
              <span className="font-700 text-brand-700 underline decoration-dotted">{priceValid ? fmtPrice(price) : '금액 입력'} ✎</span>
            </button>
          )}
          {price > 0 && (
            <div className="flex gap-1.5">
              <button type="button" onClick={() => setReg({ ...reg, payNow: false })} className={chip(!reg.payNow)}>나중에 결제</button>
              <button type="button" onClick={() => setReg({ ...reg, payNow: true })} className={chip(reg.payNow)}>지금 결제</button>
            </div>
          )}
          {reg.payNow || price === 0
            ? payFields(reg, v => setReg({ ...reg, ...v }), price)
            : <p className="text-[11px] text-gray-500">미결제로 등록합니다. 관리 후 시술 완료 결제창이나 이 카드에서 결제하세요.</p>}
          <button onClick={handleRegister} disabled={busy !== null} className="w-full py-2 rounded-lg text-xs font-700 text-white disabled:opacity-40" style={{ background: '#bc7659' }}>
            {busy === 'register' ? '처리 중...' : `${regLabel} 등록 · ${priceValid ? fmtPrice(price) : '-'}${reg.payNow || price === 0 ? ' 결제' : ' (미결제)'}`}
          </button>
        </div>
      )}
    </div>
  )

  return (
    <div className="bg-white/85 rounded-2xl border border-brand-100 p-3 mb-4">
      {err && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2 mb-2">{err}</p>}
      {pkgs.map((pkg, i) => (
        <PackageCard key={pkg.id} pkg={pkg} uses={uses.filter(u => u.package_id === pkg.id)} upgrades={upgrades.filter(u => u.package_id === pkg.id)}
          upgradeOpt={trialUpgradeOption(pkg, owned)} first={i === 0} ctx={{ busy, post, payFields, payBody, inp, chip }} />
      ))}
      {registerBox}
    </div>
  )
}

type Ctx = {
  busy: string | null
  post: (key: string, url: string, body?: object, method?: 'POST' | 'PATCH') => Promise<boolean>
  payFields: (input: PayInput, set: (v: PayInput) => void, price: number) => React.ReactNode
  payBody: (input: PayInput, price: number) => { use_prepaid: boolean; other_method: Method | null }
  inp: string
  chip: (on: boolean) => string
}

/* 등록된 패키지 1개 — 남은 횟수 / 결제 / 업그레이드 / 사용 / 내역 / 등록 취소 */
function PackageCard({ pkg, uses, upgrades, upgradeOpt, first, ctx }: {
  pkg: TrialPackageRow; uses: TrialUseRow[]; upgrades: TrialUpgradeRow[]; upgradeOpt: ReturnType<typeof trialUpgradeOption>; first: boolean; ctx: Ctx
}) {
  const { busy, post, payFields, payBody, inp, chip } = ctx
  const k = (key: string) => `${pkg.id}-${key}`
  // 미결제 첫체험권 결제
  const [payForm, setPayForm] = useState<PayInput | null>(null)
  // 등록 후 금액 수정
  const [priceEdit, setPriceEdit] = useState<{ value: string; method: Method | null } | null>(null)
  const [special, setSpecial] = useState<{ care: string; memo: string } | null>(null)
  const [showUses, setShowUses] = useState(false)
  // 업그레이드 (예: 2회 → 4회) — 결제된 패키지면 차액 결제 입력
  const [upForm, setUpForm] = useState<PayInput | null>(null)

  const label = trialCodeLabel(pkg.package_code)
  const st = trialStatus(pkg, kstToday())
  const activeUses = uses.filter(u => u.status === 'used')
  const expiredNote = st.expired ? '만료된 패키지입니다. 그래도 ' : ''
  const unpaid = isTrialUnpaid(pkg)
  const paidUpgrade = upgrades.some(u => u.payment_id)

  const handleUpgrade = async () => {
    if (!upgradeOpt || !upForm) return
    const msg = upgradeOpt.unpaid
      ? `${label} → ${upgradeOpt.label}로 바꿀까요? 금액은 ${fmtPrice(upgradeOpt.price)}(미결제)이 됩니다.`
      : `${label} → ${upgradeOpt.label}로 업그레이드하고 차액 ${fmtPrice(upgradeOpt.due)}을 오늘 결제할까요?`
    if (!confirm(`${msg}
사용 기록은 그대로, 유효기간은 오늘부터 ${TRIAL_PACKAGES[upgradeOpt.to].months}개월입니다.`)) return
    const ok = await post(k('upgrade'), `/api/trial/${pkg.id}/upgrade`, { to: upgradeOpt.to, ...(upgradeOpt.due > 0 ? payBody(upForm, upgradeOpt.due) : {}) })
    if (ok) setUpForm(null)
  }

  const cancelUpgrade = (u: TrialUpgradeRow) => {
    if (!confirm(`${trialCodeLabel(u.to_code)} 업그레이드를 취소하고 ${trialCodeLabel(u.from_code)}로 되돌릴까요?${u.payment_id ? ' 차액 결제도 함께 취소됩니다.' : ''}`)) return
    post(`upgrade-${u.id}`, `/api/trial/upgrades/${u.id}/cancel`)
  }

  const handlePay = async () => {
    if (!payForm) return
    if (!confirm(`${label} ${fmtPrice(pkg.price)}을 결제할까요?`)) return
    const ok = await post(k('pay'), `/api/trial/${pkg.id}/pay`, payBody(payForm, pkg.price))
    if (ok) setPayForm(null)
  }

  const handleUnpay = () => {
    if (!confirm(`${label} 결제 ${fmtPrice(pkg.price)}를 취소하고 미결제로 되돌릴까요?
선불로 낸 부분은 잔액으로 복원되고, 등록·사용 내역은 그대로입니다.`)) return
    post(k('unpay'), `/api/trial/${pkg.id}/unpay`)
  }

  const useBasic = () => {
    if (!confirm(`${expiredNote}베이직 케어 1회를 차감할까요?`)) return
    post(k('basic'), `/api/trial/${pkg.id}/use`, { kind: 'basic' })
  }

  const useSpecial = async () => {
    if (!special?.care) return
    if (!confirm(`${expiredNote}스페셜 케어(${special.care}) 1회를 차감할까요?`)) return
    const ok = await post(k('special'), `/api/trial/${pkg.id}/use`, { kind: 'special', care_name: special.care, memo: special.memo })
    if (ok) setSpecial(null)
  }

  const cancelUse = (u: TrialUseRow) => {
    if (!confirm(`${fmtDate(u.created_at)} ${u.kind === 'basic' ? '베이직' : `스페셜 - ${u.care_name}`} 사용을 취소할까요? 횟수가 복원됩니다.`)) return
    post(`use-${u.id}`, `/api/trial/uses/${u.id}/cancel`)
  }

  const savePrice = async () => {
    if (!priceEdit) return
    const value = Number(priceEdit.value)
    if (!confirm(`${label} 금액을 ${fmtPrice(pkg.price)} → ${fmtPrice(value)}으로 수정할까요?`)) return
    const ok = await post(k('price'), `/api/trial/${pkg.id}`, { price: value, other_method: priceEdit.method }, 'PATCH')
    if (ok) setPriceEdit(null)
  }

  const cancelPackage = () => {
    if (!confirm(unpaid || !pkg.payment_id ? `${label} 등록을 취소할까요? (결제 내역 없음)` : `${label} 등록을 취소할까요? 결제 ${fmtPrice(pkg.price)}도 함께 취소됩니다.`)) return
    post(k('cancel'), `/api/trial/${pkg.id}/cancel`)
  }

  return (
    <div className={first ? '' : 'mt-3 pt-3 border-t border-brand-100'}>
      <div className="flex items-center justify-between">
        <p className="text-xs font-700 text-gray-400">첫체험 패키지</p>
        <span className="flex gap-1">
        {unpaid && <span className="text-[10px] font-700 px-2 py-0.5 rounded-full bg-amber-500 text-white">미결제</span>}
        {st.done
          ? <span className="text-[10px] font-700 px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">사용 완료</span>
          : st.expired
            ? <span className="text-[10px] font-700 px-2 py-0.5 rounded-full bg-red-500 text-white">기간 만료</span>
            : <span className="text-[10px] font-700 px-2 py-0.5 rounded-full bg-brand-500 text-white">이용 중</span>}
        </span>
      </div>
      <div className="flex items-baseline justify-between mt-1">
        <p className="font-serif text-xl font-extrabold text-brand-700">
          {label}
          {paidUpgrade ? (
            <span className="ml-2 font-sans text-xs font-600 text-gray-500">{fmtPrice(pkg.price)}</span>
          ) : (
            <button type="button" onClick={() => setPriceEdit(p => p ? null : { value: String(pkg.price), method: null })} className="ml-2 font-sans text-xs font-600 text-gray-500 underline decoration-dotted">
              {fmtPrice(pkg.price)} ✎
            </button>
          )}
        </p>
        <p className={`text-[11px] ${st.expired ? 'text-red-400' : 'text-gray-400'}`}>
          ~{pkg.expires_on.replaceAll('-', '.')} {st.expired ? `(${-st.daysLeft}일 지남)` : `(D-${st.daysLeft})`}
        </p>
      </div>

      {unpaid && !payForm && (
        <button onClick={() => setPayForm({ usePrepaid: false, method: 'card' })} disabled={busy !== null} className="w-full mt-2 py-2 rounded-lg text-xs font-700 text-white disabled:opacity-40" style={{ background: '#d97706' }}>
          {fmtPrice(pkg.price)} 결제하기
        </button>
      )}
      {unpaid && payForm && (
        <div className="mt-2 space-y-1.5 rounded-xl bg-amber-50 p-2">
          {payFields(payForm, setPayForm, pkg.price)}
          <div className="flex gap-1.5">
            <button onClick={() => setPayForm(null)} disabled={busy !== null} className="flex-1 py-2 rounded-lg text-xs text-gray-500 bg-white border border-gray-200">닫기</button>
            <button onClick={handlePay} disabled={busy !== null} className="flex-[2] py-2 rounded-lg text-xs font-700 text-white disabled:opacity-40" style={{ background: '#bc7659' }}>
              {busy === k('pay') ? '처리 중...' : `${fmtPrice(pkg.price)} 결제`}
            </button>
          </div>
        </div>
      )}

      {upgrades.map((u, i) => (
        <p key={u.id} className="mt-1 flex items-center gap-2 text-[11px] text-gray-500">
          <span className="flex-1">
            {fmtDate(u.created_at)} {trialCodeLabel(u.from_code)} → {trialCodeLabel(u.to_code)} 업그레이드
            {u.payment_id ? ` · 차액 ${fmtPrice(u.to_price - u.from_price)}` : ''}
          </span>
          {i === 0 && (
            <button onClick={() => cancelUpgrade(u)} disabled={busy !== null} className="shrink-0 text-[10px] text-gray-400 border border-gray-200 rounded px-1.5">
              {busy === `upgrade-${u.id}` ? '...' : '취소'}
            </button>
          )}
        </p>
      ))}

      {upgradeOpt && !upForm && (
        <button onClick={() => setUpForm({ usePrepaid: false, method: 'card' })} disabled={busy !== null}
          className="w-full mt-2 py-2 rounded-lg text-xs font-700 text-brand-600 bg-brand-50 border border-brand-100 disabled:opacity-40">
          {upgradeOpt.label}로 업그레이드 · {upgradeOpt.unpaid ? `${fmtPrice(upgradeOpt.price)} (미결제)` : `차액 +${fmtPrice(upgradeOpt.due)}`}
        </button>
      )}
      {upgradeOpt && upForm && (
        <div className="mt-2 space-y-1.5 rounded-xl bg-brand-50/60 p-2">
          <p className="text-[11px] text-gray-500">
            {label} → {upgradeOpt.label} (베이직 {TRIAL_PACKAGES[upgradeOpt.to].basic} + 스페셜 {TRIAL_PACKAGES[upgradeOpt.to].special}) · 사용 기록은 그대로, 유효기간은 오늘부터 {TRIAL_PACKAGES[upgradeOpt.to].months}개월
          </p>
          {upgradeOpt.due > 0 ? payFields(upForm, setUpForm, upgradeOpt.due) : <p className="text-[11px] text-gray-500">아직 결제 전이라 금액만 {fmtPrice(upgradeOpt.price)}으로 바뀌어요.</p>}
          <div className="flex gap-1.5">
            <button onClick={() => setUpForm(null)} disabled={busy !== null} className="flex-1 py-2 rounded-lg text-xs text-gray-500 bg-white border border-gray-200">닫기</button>
            <button onClick={handleUpgrade} disabled={busy !== null} className="flex-[2] py-2 rounded-lg text-xs font-700 text-white disabled:opacity-40" style={{ background: '#bc7659' }}>
              {busy === k('upgrade') ? '처리 중...' : upgradeOpt.due > 0 ? `차액 ${fmtPrice(upgradeOpt.due)} 결제하고 업그레이드` : '업그레이드'}
            </button>
          </div>
        </div>
      )}

      {priceEdit && (
        <div className="mt-2 space-y-1.5 rounded-xl bg-gray-50 p-2">
          <input type="number" inputMode="numeric" autoFocus className={inp} value={priceEdit.value} onChange={e => setPriceEdit({ ...priceEdit, value: e.target.value })} />
          {pkg.payment_id ? (
            <>
              <p className="text-[11px] text-gray-500">결제 기록 금액도 함께 바뀌어요. 선불로 낸 부분은 그대로이고, 늘어난 금액은 아래 결제수단으로 기록돼요(선택).</p>
              <div className="flex gap-1.5">
                {METHODS.map(m => (
                  <button key={m.value} type="button" onClick={() => setPriceEdit({ ...priceEdit, method: priceEdit.method === m.value ? null : m.value })} className={chip(priceEdit.method === m.value)}>{m.label}</button>
                ))}
              </div>
            </>
          ) : (
            <p className="text-[11px] text-gray-500">아직 결제 전이라 금액만 바뀌어요.</p>
          )}
          <button onClick={savePrice} disabled={busy !== null || !(Number(priceEdit.value) >= 0) || priceEdit.value === ''} className="w-full py-2 rounded-lg text-xs font-700 text-white disabled:opacity-40" style={{ background: '#bc7659' }}>
            {busy === k('price') ? '처리 중...' : `금액을 ${fmtPrice(Number(priceEdit.value) || 0)}으로 수정`}
          </button>
        </div>
      )}

      <div className="mt-2 space-y-1.5">
        <div className="flex items-center gap-2 text-xs text-gray-600">
          <span className="w-10 font-600">베이직</span>
          <span className="text-brand-400 tracking-wider">{dots(pkg.basic_used, pkg.basic_total)}</span>
          <span className="flex-1 text-gray-400">남은 {st.basicLeft}/{pkg.basic_total}</span>
          {st.basicLeft > 0 && (
            <button onClick={useBasic} disabled={busy !== null} className="px-2.5 py-1 rounded-lg text-xs font-600 text-brand-600 bg-brand-50 border border-brand-100 disabled:opacity-40">
              {busy === k('basic') ? '...' : '베이직 사용'}
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs text-gray-600">
          <span className="w-10 font-600">스페셜</span>
          <span className="text-brand-400 tracking-wider">{dots(pkg.special_used, pkg.special_total)}</span>
          <span className="flex-1 text-gray-400">남은 {st.specialLeft}/{pkg.special_total}</span>
          {st.specialLeft > 0 && (
            <button onClick={() => setSpecial(s => s ? null : { care: '', memo: '' })} disabled={busy !== null} className="px-2.5 py-1 rounded-lg text-xs font-600 text-brand-600 bg-brand-50 border border-brand-100 disabled:opacity-40">
              스페셜 사용 {special ? '▴' : '▾'}
            </button>
          )}
        </div>
      </div>

      {special && (
        <div className="mt-2 space-y-1.5 rounded-xl bg-gray-50 p-2">
          <div className="flex flex-wrap gap-1.5">
            {SPECIAL_CARES.map(c => (
              <button key={c} onClick={() => setSpecial({ ...special, care: c })} className={chip(special.care === c)}>{c}</button>
            ))}
          </div>
          <input className={inp} placeholder="메모 (선택)" value={special.memo} onChange={e => setSpecial({ ...special, memo: e.target.value })} />
          <button onClick={useSpecial} disabled={busy !== null || !special.care} className="w-full py-2 rounded-lg text-xs font-700 text-white disabled:opacity-40" style={{ background: '#bc7659' }}>
            {busy === k('special') ? '처리 중...' : special.care ? `스페셜 - ${special.care} 1회 차감` : '시술을 선택하세요'}
          </button>
        </div>
      )}

      {uses.length > 0 && (
        <button onClick={() => setShowUses(v => !v)} className="w-full text-[11px] text-brand-500 mt-2">
          {showUses ? '사용 내역 접기 ▲' : `사용 내역 보기 (${activeUses.length}) ▼`}
        </button>
      )}

      {showUses && (
        <div className="mt-2 space-y-1">
          {uses.map(u => (
            <div key={u.id} className={`flex items-center gap-2 text-[11px] ${u.status === 'cancelled' ? 'text-gray-300 line-through' : 'text-gray-600'}`}>
              <span className="shrink-0 text-gray-300">{fmtDate(u.created_at)}</span>
              <span className="flex-1">{u.kind === 'basic' ? '베이직' : `스페셜 - ${u.care_name}`}{u.memo ? ` · ${u.memo}` : ''}</span>
              {u.status === 'used' && (
                <button onClick={() => cancelUse(u)} disabled={busy !== null} className="shrink-0 text-[10px] text-gray-400 border border-gray-200 rounded px-1.5">취소</button>
              )}
            </div>
          ))}
        </div>
      )}

      {!unpaid && !paidUpgrade && pkg.payment_id && pkg.price > 0 && (
        <button onClick={handleUnpay} disabled={busy !== null} className="w-full mt-2 text-[11px] text-gray-400 hover:text-red-400">
          {busy === k('unpay') ? '...' : '결제 취소 (미결제로 되돌리기)'}
        </button>
      )}

      {activeUses.length === 0 && (
        <button onClick={cancelPackage} disabled={busy !== null} className="w-full mt-2 text-[11px] text-gray-400 hover:text-red-400">
          {busy === k('cancel') ? '...' : '등록 취소'}
        </button>
      )}
    </div>
  )
}
