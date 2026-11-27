'use client'

import { useEffect, useState } from 'react'
import { splitDeduction } from '@/lib/booking/prepaid'
import { MAX_TRIAL_USES, SPECIAL_CARES, TRIAL_PACKAGES, allocateTrialUses, defaultTrialChoice, isTrialUnpaid, kstToday, trialCodeLabel, trialStatus, trialStatusMany, type TrialCode, type TrialKind, type TrialPackageRow } from '@/lib/booking/trial'
import { inReferralWindow, referralReward } from '@/lib/referral'

type Method = 'card' | 'cash' | 'transfer'
const METHODS: { value: Method; label: string }[] = [
  { value: 'card', label: '카드' },
  { value: 'cash', label: '현금' },
  { value: 'transfer', label: '계좌이체' },
]
const won = (n: number) => n.toLocaleString() + '원'

/* ── 시술 완료 결제 시트 ── */
export default function PaymentSheet({ reservation, onDone, onCancel }: {
  reservation: { id: number; customer_id: number | null; customer_name: string; product_name: string | null; price: number | null }
  onDone: () => void
  onCancel: () => void
}) {
  const [balance, setBalance] = useState<{ cash: number; bonus: number } | null>(null)
  const [amount, setAmount] = useState(String(reservation.price ?? ''))
  const [usePrepaid, setUsePrepaid] = useState(false)
  const [method, setMethod] = useState<Method>('card')
  const [memo, setMemo] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  // 첫체험 차감 — 켜면 결제 금액 0원(수정 가능), 끄면 원래 금액 복원
  const [trialPkgs, setTrialPkgs] = useState<TrialPackageRow[]>([]) // 유효 첫체험권 (종류별 1개씩 여러 개 가능)
  const [trialOn, setTrialOn] = useState(false)
  // 이번에 차감할 첫체험 (시술 여러 개 동시면 최대 MAX_TRIAL_USES 개)
  const [trialSel, setTrialSel] = useState<{ kind: TrialKind; care: string }[]>([{ kind: 'basic', care: '' }])
  const [amountBeforeTrial, setAmountBeforeTrial] = useState('')
  // 미결제 첫체험권 — 이번에 함께 결제 (기본 모두 결제, 끈 것만 기록)
  const [skipPay, setSkipPay] = useState<number[]>([])
  // 아직 없는 종류의 첫체험권 — 이 화면에서 등록(미결제) 후 바로 차감
  const [trialLoaded, setTrialLoaded] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [regCodes, setRegCodes] = useState<TrialCode[]>([]) // 함께 등록할 패키지 (여러 개 선택 가능)

  // 고객 선불 잔액 조회
  useEffect(() => {
    if (!reservation.customer_id) return
    fetch(`/api/customers/${reservation.customer_id}`)
      .then(r => r.ok ? r.json() : null)
      .then(c => {
        if (!c) return
        const b = { cash: c.prepaid_cash ?? 0, bonus: c.prepaid_bonus ?? 0 }
        setBalance(b)
        if (b.cash + b.bonus > 0) setUsePrepaid(true)
      })
  }, [reservation.customer_id])

  // 고객의 유효 첫체험권 조회
  useEffect(() => {
    if (!reservation.customer_id) return
    fetch(`/api/customers/${reservation.customer_id}/trial`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.packages) setTrialPkgs(d.packages); if (d) setTrialLoaded(true) })
  }, [reservation.customer_id])

  // 소개자 — 적용 기간이면 결제 총액의 10% 적립 안내
  const [referral, setReferral] = useState<{ referrer: { name: string } | null; window: { start: string } | null } | null>(null)
  useEffect(() => {
    if (!reservation.customer_id) return
    fetch(`/api/customers/${reservation.customer_id}/referral`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.referrer) setReferral(d) })
  }, [reservation.customer_id])

  const today = kstToday()
  const trialSt = trialPkgs.length > 0 ? trialStatusMany(trialPkgs, today) : null
  const trialAvailable = !!trialSt && !trialSt.done
  // 사용마다 차감할 패키지 — 그 종류가 남은 것 중 만료 안 된 것, 만료일 빠른 순 (앞 사용분 빼고)
  const usePkgs = trialOn ? allocateTrialUses(trialPkgs, trialSel.map(t => t.kind), today) : []
  const usePkgExpired = usePkgs.some(p => !!p && trialStatus(p, today).expired)
  // i번째 사용에서 고를 수 있는 남은 횟수 (다른 사용분 제외)
  const leftFor = (i: number, k: TrialKind) => !trialSt ? 0
    : (k === 'basic' ? trialSt.basicLeft : trialSt.specialLeft) - trialSel.filter((t, j) => j !== i && t.kind === k).length
  const canAddUse = trialOn && trialSel.length < MAX_TRIAL_USES && !!trialSt && trialSt.basicLeft + trialSt.specialLeft > trialSel.length
  const setSel = (i: number, v: { kind: TrialKind; care: string }) => setTrialSel(sel => sel.map((t, j) => (j === i ? v : t)))
  const addUse = () => {
    const kind: TrialKind = leftFor(trialSel.length, 'special') > 0 ? 'special' : 'basic'
    setTrialSel(sel => [...sel, { kind, care: '' }])
  }
  const ownedCodes = new Set(trialPkgs.map(p => p.package_code))
  const availCodes = (Object.keys(TRIAL_PACKAGES) as TrialCode[]).filter(c => !ownedCodes.has(c))

  const toggleTrial = (on: boolean, st = trialSt) => {
    if (!st) return
    setTrialOn(on)
    if (on) {
      const guess = defaultTrialChoice(reservation.product_name)
      const canBasic = st.basicLeft > 0
      const canSpecial = st.specialLeft > 0
      if (guess?.kind === 'special' && canSpecial) setTrialSel([{ kind: 'special', care: guess.care }])
      else if (guess?.kind === 'basic' && canBasic) setTrialSel([{ kind: 'basic', care: '' }])
      else setTrialSel([{ kind: canBasic ? 'basic' : 'special', care: '' }])
      setAmountBeforeTrial(amount)
      setAmount('0')
    } else {
      setAmount(amountBeforeTrial || String(reservation.price ?? ''))
    }
  }
  const registerTrial = async () => {
    if (regCodes.length === 0) return
    const defs = regCodes.map(c => TRIAL_PACKAGES[c])
    const names = defs.map(d => `${d.label}(${won(d.price)})`).join(' + ')
    if (!confirm(`${names}을 등록${trialOn ? '할까요?' : '하고 이번 시술에 차감할까요?'}
${defs.length > 1 ? '종류마다 따로 등록되고 유효기간도 각각입니다.\n' : ''}첫체험권 금액은 이번 완료 처리에 함께 결제됩니다.`)) return
    setRegistering(true); setErr('')
    const res = await fetch(`/api/customers/${reservation.customer_id}/trial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codes: regCodes, pay_later: true }),
    }).catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    setRegistering(false)
    if (!res?.ok || !data?.packages) { setErr(data?.error ?? '첫체험권 등록 실패'); return }
    const next = [...trialPkgs, ...(data.packages as TrialPackageRow[])]
    setTrialPkgs(next)
    setRegCodes([])
    if (!trialOn) toggleTrial(true, trialStatusMany(next, today))
  }
  const trialLabel = trialSel.map(t => (t.kind === 'basic' ? '베이직' : `스페셜${t.care ? ` - ${t.care}` : ''}`)).join(' + ')

  const value = Number(amount) || 0
  const unpaidPkgs = trialPkgs.filter(p => isTrialUnpaid(p))
  const payPkgs = unpaidPkgs.filter(p => !skipPay.includes(p.id))
  const trialDue = payPkgs.reduce((n, p) => n + p.price, 0)
  const total = value + trialDue
  const split = usePrepaid && balance ? splitDeduction(total, balance.cash, balance.bonus) : { cash: 0, bonus: 0, other: total }
  const hasBalance = !!balance && balance.cash + balance.bonus > 0
  const referralBonus = referral?.referrer && inReferralWindow(referral.window?.start ?? null, kstToday()) ? referralReward(value) + referralReward(trialDue) : 0

  const submit = async () => {
    if (amount === '' || value < 0) { setErr('결제 금액을 입력하세요'); return }
    if (trialOn && trialSel.some(t => t.kind === 'special' && !t.care)) { setErr('첫체험 스페셜 케어 시술을 선택하세요'); return }
    if (trialOn && usePkgs.some(p => !p)) { setErr('차감할 첫체험권이 없습니다'); return }
    if (trialOn && usePkgExpired && !confirm('만료된 첫체험권입니다. 그래도 차감할까요?')) return
    setSaving(true); setErr('')
    const res = await fetch(`/api/reservations/${reservation.id}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: value, use_prepaid: usePrepaid && hasBalance, other_method: split.other > 0 ? method : null, memo: memo || null,
        ...(trialOn ? { trials: trialSel.map((t, i) => ({ package_id: usePkgs[i]!.id, kind: t.kind, care_name: t.kind === 'special' ? t.care : null })) } : {}),
        ...(payPkgs.length > 0 ? { trial_payment: { package_ids: payPkgs.map(p => p.id) } } : {}),
      }),
    })
    const data = await res.json()
    setSaving(false)
    if (!res.ok) { setErr(data.error ?? '처리 실패'); return }
    onDone()
  }

  const inp = "w-full text-sm rounded-xl border border-gray-200 px-3 py-2.5 outline-none bg-gray-50 focus:bg-white focus:border-brand-300 transition-colors"
  const lbl = "block text-xs font-600 text-gray-500 mb-1"

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/30" onClick={onCancel} />
      <div className="relative bg-white rounded-t-3xl px-4 pt-5 pb-8 space-y-3 max-h-[90vh] overflow-y-auto">
        <div className="w-10 h-1 bg-gray-200 rounded-full mx-auto mb-2" />
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-serif text-lg font-extrabold text-brand-700">시술 완료 · 결제</h2>
          <button onClick={onCancel} aria-label="닫기" className="shrink-0 w-9 h-9 rounded-full border border-gray-200 bg-white flex items-center justify-center text-gray-500 text-lg active:bg-gray-100">✕</button>
        </div>
        <p className="text-xs text-gray-500">{reservation.customer_name} · {reservation.product_name ?? '시술'}</p>
        {err && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{err}</p>}

        {trialAvailable && trialSt && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 space-y-2">
            <label className="flex items-center justify-between">
              <span className="text-xs font-700 text-amber-800">
                🎁 첫체험 사용 (베이직 {trialSt.basicLeft} · 스페셜 {trialSt.specialLeft} 남음{trialSt.expired ? ' · 기간 만료' : ''})
              </span>
              <input type="checkbox" checked={trialOn} onChange={e => toggleTrial(e.target.checked)} className="w-4 h-4 accent-[#bc7659]" />
            </label>
            {trialOn && (
              <>
                {trialSel.map((t, i) => {
                  const p = usePkgs[i]
                  return (
                    <div key={i} className={`space-y-2${i > 0 ? ' pt-2 border-t border-amber-200' : ''}`}>
                      {trialSel.length > 1 && (
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-700 text-amber-800">시술 {i + 1}</span>
                          {i > 0 && (
                            <button type="button" onClick={() => setTrialSel(sel => sel.filter((_, j) => j !== i))} className="text-[11px] text-amber-700 underline">빼기</button>
                          )}
                        </div>
                      )}
                      <div className="flex gap-1.5">
                        {(['basic', 'special'] as const).map(k => {
                          const left = leftFor(i, k)
                          return (
                            <button key={k} type="button" disabled={left <= 0} onClick={() => setSel(i, { kind: k, care: k === 'special' && t.kind === 'special' ? t.care : '' })}
                              className="flex-1 py-1.5 rounded-lg text-xs font-600 border disabled:opacity-30"
                              style={t.kind === k ? { background: '#bc7659', color: '#fff', borderColor: '#bc7659' } : { color: '#a5624a', borderColor: '#f3e6de', background: '#fff' }}>
                              {k === 'basic' ? '베이직' : '스페셜'} ({Math.max(left, 0)})
                            </button>
                          )
                        })}
                      </div>
                      {t.kind === 'special' && (
                        <div className="flex flex-wrap gap-1.5">
                          {SPECIAL_CARES.map(c => (
                            <button key={c} type="button" onClick={() => setSel(i, { kind: 'special', care: c })} className="px-2.5 py-1 rounded-full text-xs font-600 border"
                              style={t.care === c ? { background: '#bc7659', color: '#fff', borderColor: '#bc7659' } : { color: '#a5624a', borderColor: '#f3e6de', background: '#fff' }}>
                              {c}
                            </button>
                          ))}
                        </div>
                      )}
                      {trialPkgs.length > 1 && p && (
                        <p className="text-[11px] text-amber-700">→ {trialCodeLabel(p.package_code)}에서 차감 (~{p.expires_on.replaceAll('-', '.')}{trialStatus(p, today).expired ? ' · 만료' : ''})</p>
                      )}
                    </div>
                  )
                })}
                {canAddUse && (
                  <button type="button" onClick={addUse} className="w-full py-1.5 rounded-lg text-xs font-600 border border-dashed border-amber-300 text-amber-800 bg-white">
                    + 하나 더 사용 (시술 {MAX_TRIAL_USES}개 동시)
                  </button>
                )}
                <p className="text-[11px] text-amber-700">첫체험권은 이미 결제된 상품이라 결제 금액을 0원으로 바꿨어요. 추가 비용이 있으면 금액을 고쳐 주세요.</p>
              </>
            )}
          </div>
        )}

        {reservation.customer_id && trialLoaded && availCodes.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 space-y-2">
            <p className="text-xs font-700 text-amber-800">
              🎁 첫체험권 {trialPkgs.length > 0 ? '추가 등록' : '등록 후 사용'}
              {availCodes.length > 1 && <span className="font-normal text-amber-600"> (여러 개 선택 가능)</span>}
            </p>
            <div className="flex gap-1.5">
              {availCodes.map(code => {
                const d = TRIAL_PACKAGES[code]
                const on = regCodes.includes(code)
                return (
                  <button key={code} type="button" disabled={registering} aria-pressed={on}
                    onClick={() => setRegCodes(cs => on ? cs.filter(c => c !== code) : [...cs, code])}
                    className="flex-1 py-1.5 rounded-lg text-xs font-600 border disabled:opacity-40"
                    style={on ? { background: '#bc7659', color: '#fff', borderColor: '#bc7659' } : { color: '#a5624a', borderColor: '#f3e6de', background: '#fff' }}>
                    {on ? '✓ ' : ''}{d.label} {won(d.price)}
                    <span className={`block text-[9px] ${on ? 'text-white/80' : 'text-amber-600'}`}>베이직 {d.basic} + 스페셜 {d.special} · {d.months}개월</span>
                  </button>
                )
              })}
            </div>
            {regCodes.length > 0 && (
              <button type="button" disabled={registering} onClick={registerTrial}
                className="w-full py-2 rounded-lg text-xs font-700 text-white disabled:opacity-40" style={{ background: '#bc7659' }}>
                {registering ? '등록 중...' : `${regCodes.map(c => TRIAL_PACKAGES[c].label).join(' + ')} 등록 · ${won(regCodes.reduce((n, c) => n + TRIAL_PACKAGES[c].price, 0))}`}
              </button>
            )}
          </div>
        )}

        {unpaidPkgs.map(p => {
          const payNow = !skipPay.includes(p.id)
          return (
            <label key={p.id} className="flex items-center justify-between rounded-xl border border-amber-300 bg-amber-50 p-3">
              <span className="text-xs font-700 text-amber-800">
                💳 {trialCodeLabel(p.package_code)} 미결제 {won(p.price)}
                <span className="block text-[11px] font-normal text-amber-700">{payNow ? '이번에 함께 결제합니다' : '이번엔 결제하지 않음 (첫체험 카드에서 나중에 결제)'}</span>
              </span>
              <input type="checkbox" checked={payNow} onChange={e => setSkipPay(ids => e.target.checked ? ids.filter(i => i !== p.id) : [...ids, p.id])} className="w-4 h-4 accent-[#bc7659]" />
            </label>
          )
        })}

        <div>
          <label className={lbl}>{trialDue > 0 ? '시술 결제 금액 (원)' : '결제 금액 (원)'}</label>
          <input type="number" className={inp} value={amount} onChange={e => setAmount(e.target.value)} />
        </div>

        {hasBalance && balance && (
          <div className="rounded-xl border border-brand-100 bg-brand-50/60 p-3 space-y-1.5">
            <label className="flex items-center justify-between">
              <span className="text-xs font-700 text-brand-700">선불 사용 (잔액 {won(balance.cash + balance.bonus)})</span>
              <input type="checkbox" checked={usePrepaid} onChange={e => setUsePrepaid(e.target.checked)} className="w-4 h-4 accent-[#bc7659]" />
            </label>
            <p className="text-[11px] text-gray-400">실제 {won(balance.cash)} · 보너스 {won(balance.bonus)}</p>
            {usePrepaid && (
              <p className="text-[11px] text-brand-600">
                차감 예정: 실제 {won(split.cash)} + 보너스 {won(split.bonus)} (잔액 비율)
              </p>
            )}
          </div>
        )}
        {!reservation.customer_id && <p className="text-[11px] text-gray-400">고객이 연결되지 않은 예약이라 선불을 사용할 수 없습니다.</p>}

        {split.other > 0 && (
          <div>
            <label className={lbl}>{usePrepaid && hasBalance ? `부족분 ${won(split.other)} 결제수단` : '결제수단'}</label>
            <div className="flex gap-1.5">
              {METHODS.map(m => (
                <button key={m.value} onClick={() => setMethod(m.value)} className="flex-1 py-2 rounded-xl text-xs font-600 border transition-colors"
                  style={method === m.value ? { background: '#bc7659', color: '#fff', borderColor: '#bc7659' } : { color: '#a5624a', borderColor: '#f3e6de' }}>
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {referralBonus > 0 && referral?.referrer && (
          <p className="text-[11px] text-brand-600 bg-brand-50/60 rounded-lg px-3 py-2">🤝 소개자 {referral.referrer.name}님께 소개 보너스 {won(referralBonus)} 적립</p>
        )}

        <div>
          <label className={lbl}>메모</label>
          <input className={inp} value={memo} onChange={e => setMemo(e.target.value)} placeholder="선택" />
        </div>

        <div className="flex gap-2 pt-1">
          <button onClick={onCancel} className="flex-1 py-2.5 rounded-xl text-sm font-600 text-gray-500 bg-gray-100">닫기</button>
          <button onClick={submit} disabled={saving} className="flex-1 py-2.5 rounded-xl text-sm font-700 text-white disabled:opacity-40" style={{ background: '#7c9a7e' }}>
            {saving ? '처리 중...' : `${won(total)} 완료 처리${trialOn ? ` · 첫체험 ${trialLabel}` : ''}${trialDue > 0 ? ' (첫체험권 포함)' : ''}`}
          </button>
        </div>
      </div>
    </div>
  )
}
