'use client'

import { useEffect, useState } from 'react'
import { splitDeduction } from '@/lib/booking/prepaid'
import {
  MAX_TRIAL_USES, SPECIAL_CARES, TRIAL_PACKAGES, allocateTrialUses, defaultTrialChoice, isTrialProduct, isTrialUnpaid, kstToday,
  plannedTrialPackages, trialCodeLabel, trialStatus, trialStatusMany, trialUpgradeOption, type TrialCode, type TrialKind, type TrialPackageRow,
} from '@/lib/booking/trial'
import { inReferralWindow, referralReward } from '@/lib/referral'

type Method = 'card' | 'cash' | 'transfer'
const METHODS: { value: Method; label: string }[] = [
  { value: 'card', label: '카드' },
  { value: 'cash', label: '현금' },
  { value: 'transfer', label: '계좌이체' },
]
const CODES = Object.keys(TRIAL_PACKAGES) as TrialCode[]
const won = (n: number) => n.toLocaleString() + '원'
const dot = (d: string) => d.slice(5).replace('-', '.')
type Use = { kind: TrialKind; care: string }

/* ── 시술 완료 시트 (영수증형) ──
   ① 오늘 시술: 결제 / 첫체험 차감  ② 첫체험권: 구매·업그레이드  ③ 결제: 항목별 금액 → 받을 금액
   모든 처리는 마지막 '완료' 한 번에 (팝업을 닫으면 아무것도 저장되지 않음) */
export default function PaymentSheet({ reservation, onDone, onCancel }: {
  reservation: { id: number; customer_id: number | null; customer_name: string; product_name: string | null; price: number | null }
  onDone: () => void
  onCancel: () => void
}) {
  const cid = reservation.customer_id
  const listPrice = reservation.price ?? 0
  const [balance, setBalance] = useState<{ cash: number; bonus: number } | null>(null)
  const [referral, setReferral] = useState<{ referrer: { name: string } | null; window: { start: string } | null } | null>(null)
  const [pkgs, setPkgs] = useState<TrialPackageRow[]>([])
  const [loaded, setLoaded] = useState(!cid)

  const [mode, setMode] = useState<'pay' | 'trial'>('pay')
  const [uses, setUses] = useState<Use[]>([{ kind: 'basic', care: '' }])
  const [amountEdit, setAmountEdit] = useState<string | null>(null) // 시술 금액 직접 수정 (null = 자동)
  const [buy, setBuy] = useState<TrialCode[]>([])
  const [upgrade, setUpgrade] = useState(false)
  const [skipPay, setSkipPay] = useState<number[]>([]) // 미결제 첫체험권 중 이번에 안 받을 것
  const [usePrepaid, setUsePrepaid] = useState(false)
  const [method, setMethod] = useState<Method>('card')
  const [memo, setMemo] = useState('')
  const [memoOpen, setMemoOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const today = kstToday()

  useEffect(() => {
    if (!cid) return
    Promise.all([
      fetch(`/api/customers/${cid}`).then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/customers/${cid}/trial`).then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/customers/${cid}/referral`).then(r => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([c, t, ref]) => {
      if (c) {
        const b = { cash: c.prepaid_cash ?? 0, bonus: c.prepaid_bonus ?? 0 }
        setBalance(b)
        if (b.cash + b.bonus > 0) setUsePrepaid(true)
      }
      if (ref?.referrer) setReferral(ref)
      const list: TrialPackageRow[] = t?.packages ?? []
      setPkgs(list)
      // 기본 선택 — 첫체험 상품인데 첫체험권이 없으면 2회권 구매 + 베이직 차감, 남은 횟수가 시술과 맞으면 차감
      const guess = defaultTrialChoice(reservation.product_name)
      const st = trialStatusMany(list, today)
      if (isTrialProduct(reservation.product_name) && list.length === 0) {
        setBuy(['trial2']); setMode('trial'); setUses([{ kind: 'basic', care: '' }])
      } else if (guess && (guess.kind === 'basic' ? st.basicLeft : st.specialLeft) > 0) {
        setMode('trial'); setUses([{ kind: guess.kind, care: guess.kind === 'special' ? guess.care : '' }])
      }
      setLoaded(true)
    })
  }, [cid, reservation.product_name, today])

  /* ── 첫체험권: 보유 + 이번 구매·업그레이드 반영 ── */
  const owned = new Set(pkgs.map(p => p.package_code))
  const upg = pkgs.map(p => ({ pkg: p, opt: trialUpgradeOption(p, owned) })).find(x => x.opt)
  const upgradeOn = upgrade && !!upg && !buy.includes(upg.opt!.to)
  const buyable = CODES.filter(c => !owned.has(c))
  const planned = plannedTrialPackages(pkgs, { register: buy, upgrade: upgradeOn ? { package_id: upg!.pkg.id, to: upg!.opt!.to } : null }, today)
  const st = planned.length > 0 ? trialStatusMany(planned, today) : null
  const trialLeft = st ? st.basicLeft + st.specialLeft : 0
  const trialMode = mode === 'trial' && trialLeft > 0
  const usePkgs = trialMode ? allocateTrialUses(planned, uses.map(u => u.kind), today) : []
  const leftFor = (i: number, k: TrialKind) => !st ? 0
    : (k === 'basic' ? st.basicLeft : st.specialLeft) - uses.filter((u, j) => j !== i && u.kind === k).length

  const setUse = (i: number, v: Use) => setUses(us => us.map((u, j) => (j === i ? v : u)))
  const pickMode = (m: 'pay' | 'trial') => {
    setMode(m); setAmountEdit(null)
    if (m === 'trial' && st) {
      setUses(us => us.slice(0, 1).map(u => ((u.kind === 'basic' ? st.basicLeft : st.specialLeft) > 0 ? u : { kind: st.basicLeft > 0 ? 'basic' : 'special', care: '' })))
    }
  }
  const toggleBuy = (code: TrialCode) => setBuy(b => (b.includes(code) ? b.filter(c => c !== code) : CODES.filter(c => c === code || b.includes(c))))

  /* ── 결제 요약 ── */
  const serviceAuto = trialMode ? 0 : listPrice
  const serviceAmount = amountEdit === null ? serviceAuto : Number(amountEdit) || 0
  const lines: { key: string; label: string; sub?: string; amount: number; toggle?: { on: boolean; set: (on: boolean) => void } }[] = []
  for (const code of buy) {
    const d = TRIAL_PACKAGES[code]
    lines.push({ key: `buy-${code}`, label: `${d.label} 구매`, sub: `베이직 ${d.basic} + 스페셜 ${d.special} · ${d.months}개월`, amount: d.price })
  }
  if (upgradeOn && upg!.opt!.due > 0) {
    lines.push({ key: 'upgrade', label: `${trialCodeLabel(upg!.pkg.package_code)} → ${upg!.opt!.label} 업그레이드`, sub: '차액', amount: upg!.opt!.due })
  }
  for (const p of planned.filter(p => p.id > 0 && isTrialUnpaid(p))) {
    const on = !skipPay.includes(p.id)
    lines.push({
      key: `unpaid-${p.id}`, label: `${trialCodeLabel(p.package_code)} 미결제분`, sub: on ? '이번에 받기' : '나중에 받기 (고객 상세 첫체험 카드)', amount: on ? p.price : 0,
      toggle: { on, set: v => setSkipPay(ids => (v ? ids.filter(i => i !== p.id) : [...ids, p.id])) },
    })
  }
  const trialDue = lines.reduce((n, l) => n + l.amount, 0)
  const total = serviceAmount + trialDue
  const hasBalance = !!balance && balance.cash + balance.bonus > 0
  const split = usePrepaid && hasBalance ? splitDeduction(total, balance!.cash, balance!.bonus) : { cash: 0, bonus: 0, other: total }
  const referralBonus = referral?.referrer && inReferralWindow(referral.window?.start ?? null, today)
    ? referralReward(serviceAmount) + lines.reduce((n, l) => n + referralReward(l.amount), 0) : 0

  const submit = async () => {
    if (amountEdit !== null && (amountEdit === '' || !Number.isInteger(Number(amountEdit)) || Number(amountEdit) < 0)) { setErr('시술 금액을 0원 이상으로 입력하세요'); return }
    if (trialMode && uses.some(u => u.kind === 'special' && !u.care)) { setErr('스페셜 케어 시술을 선택하세요'); return }
    if (trialMode && usePkgs.some(p => !p)) { setErr('차감할 첫체험 횟수가 부족합니다'); return }
    if (trialMode && usePkgs.some(p => !!p && trialStatus(p, today).expired) && !confirm('유효기간이 지난 첫체험권입니다. 그래도 차감할까요?')) return
    setSaving(true); setErr('')
    const unpaidIds = planned.filter(p => p.id > 0 && isTrialUnpaid(p) && !skipPay.includes(p.id)).map(p => p.id)
    const res = await fetch(`/api/reservations/${reservation.id}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: serviceAmount, use_prepaid: usePrepaid && hasBalance, other_method: split.other > 0 ? method : null, memo: memo.trim() || null,
        ...(trialMode ? { trials: uses.map(u => ({ kind: u.kind, care_name: u.kind === 'special' ? u.care : null })) } : {}),
        ...(buy.length > 0 ? { trial_register: { codes: buy } } : {}),
        ...(upgradeOn ? { trial_upgrade: { package_id: upg!.pkg.id, to: upg!.opt!.to } } : {}),
        ...(unpaidIds.length > 0 ? { trial_payment: { package_ids: unpaidIds } } : {}),
      }),
    }).catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    setSaving(false)
    if (!res?.ok) { setErr(data?.error ?? '처리에 실패했습니다. 다시 시도하세요'); return }
    onDone()
  }

  /* ── 화면 ── */
  const card = 'rounded-2xl border border-gray-100 bg-white p-3 space-y-2.5'
  const head = 'text-[11px] font-700 text-gray-400 tracking-wide'
  const chip = (on: boolean) => on
    ? { background: '#bc7659', color: '#fff', borderColor: '#bc7659' }
    : { color: '#a5624a', borderColor: '#f3e6de', background: '#fff' }
  const inp = 'w-full text-sm rounded-xl border border-gray-200 px-3 py-2 outline-none bg-gray-50 focus:bg-white focus:border-brand-300'

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/30" onClick={onCancel} />
      <div className="relative bg-gray-50 rounded-t-3xl px-4 pt-5 pb-6 space-y-3 max-h-[92vh] overflow-y-auto">
        <div className="w-10 h-1 bg-gray-200 rounded-full mx-auto mb-1" />
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-lg font-extrabold text-brand-700">시술 완료</h2>
            <p className="text-xs text-gray-500">{reservation.customer_name} · {reservation.product_name ?? '시술'}</p>
          </div>
          <button onClick={onCancel} aria-label="닫기" className="shrink-0 w-9 h-9 rounded-full border border-gray-200 bg-white flex items-center justify-center text-gray-500 text-lg active:bg-gray-100">✕</button>
        </div>

        {!loaded ? <p className="text-xs text-gray-400 py-6 text-center">불러오는 중...</p> : (
          <>
            {/* ① 오늘 시술 */}
            <section className={card}>
              <p className={head}>① 오늘 시술</p>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-700 text-gray-800 truncate">{reservation.product_name ?? '시술'}</span>
                <div className="flex shrink-0 rounded-xl border border-gray-200 p-0.5 bg-gray-50" role="radiogroup" aria-label="처리 방식">
                  {(['pay', 'trial'] as const).map(m => {
                    const disabled = m === 'trial' && trialLeft === 0
                    const on = m === 'trial' ? trialMode : !trialMode
                    return (
                      <button key={m} type="button" role="radio" aria-checked={on} disabled={disabled} onClick={() => pickMode(m)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-700 disabled:opacity-30 ${on ? 'bg-white shadow-sm text-brand-700' : 'text-gray-400'}`}>
                        {m === 'pay' ? `결제 ${won(listPrice)}` : '첫체험 차감'}
                      </button>
                    )
                  })}
                </div>
              </div>
              {!trialMode && trialLeft === 0 && cid && (
                <p className="text-[11px] text-gray-400">첫체험으로 하려면 아래 ②에서 첫체험권을 골라 주세요.</p>
              )}

              {trialMode && uses.map((u, i) => {
                const p = usePkgs[i]
                return (
                  <div key={i} className={`space-y-2 ${i > 0 ? 'pt-2.5 border-t border-dashed border-gray-200' : ''}`}>
                    {uses.length > 1 && (
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-700 text-gray-500">첫체험 {i + 1}</span>
                        {i > 0 && <button type="button" onClick={() => setUses(us => us.filter((_, j) => j !== i))} className="text-[11px] text-gray-400 underline">빼기</button>}
                      </div>
                    )}
                    <div className="flex gap-1.5">
                      {(['basic', 'special'] as const).map(k => {
                        const left = leftFor(i, k)
                        return (
                          <button key={k} type="button" disabled={left <= 0 && u.kind !== k} onClick={() => setUse(i, { kind: k, care: k === 'special' && u.kind === 'special' ? u.care : '' })}
                            className="flex-1 py-2 rounded-xl text-xs font-700 border disabled:opacity-30" style={chip(u.kind === k)}>
                            {k === 'basic' ? '베이직' : '스페셜'} <span className="font-500 opacity-80">남은 {Math.max(left, 0)}</span>
                          </button>
                        )
                      })}
                    </div>
                    {u.kind === 'special' && (
                      <div className="flex flex-wrap gap-1.5">
                        {SPECIAL_CARES.map(c => (
                          <button key={c} type="button" onClick={() => setUse(i, { kind: 'special', care: c })} className="px-3 py-1 rounded-full text-xs font-600 border" style={chip(u.care === c)}>{c}</button>
                        ))}
                      </div>
                    )}
                    {p && planned.length > 1 && (
                      <p className="text-[11px] text-gray-400">{trialCodeLabel(p.package_code)}에서 차감 · ~{dot(p.expires_on)}{trialStatus(p, today).expired ? ' · 기간 지남' : ''}</p>
                    )}
                  </div>
                )
              })}
              {trialMode && uses.length < MAX_TRIAL_USES && trialLeft > uses.length && (
                <button type="button" onClick={() => setUses(us => [...us, { kind: leftFor(us.length, 'special') > 0 ? 'special' : 'basic', care: '' }])}
                  className="w-full py-1.5 rounded-xl text-xs font-600 border border-dashed border-gray-300 text-gray-500">
                  + 첫체험 하나 더 (시술 {MAX_TRIAL_USES}개 동시)
                </button>
              )}
            </section>

            {/* ② 첫체험권 */}
            {cid && (pkgs.length > 0 || buyable.length > 0) && (
              <section className={card}>
                <p className={head}>② 첫체험권</p>
                {pkgs.length > 0 && (
                  <div className="space-y-1">
                    {pkgs.map(p => {
                      const s = trialStatus(p, today)
                      return (
                        <p key={p.id} className="text-xs text-gray-600 flex flex-wrap gap-x-1.5">
                          <span className="font-700 text-gray-800">{trialCodeLabel(p.package_code)}</span>
                          <span>베이직 {s.basicLeft} · 스페셜 {s.specialLeft} 남음</span>
                          <span className="text-gray-400">~{dot(p.expires_on)}{s.expired ? ' 기간 지남' : ''}</span>
                          {isTrialUnpaid(p) && <span className="text-amber-700 font-600">미결제</span>}
                        </p>
                      )
                    })}
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {upg && !buy.includes(upg.opt!.to) && (
                    <button type="button" aria-pressed={upgradeOn} onClick={() => setUpgrade(v => !v)} className="flex-1 min-w-[45%] py-2 rounded-xl text-xs font-700 border" style={chip(upgradeOn)}>
                      {upgradeOn ? '✓ ' : ''}{upg.opt!.label}로 업그레이드
                      <span className={`block text-[10px] font-500 ${upgradeOn ? 'text-white/80' : 'text-gray-400'}`}>
                        {upg.opt!.unpaid ? `금액 ${won(upg.opt!.price)} (미결제)` : `차액 +${won(upg.opt!.due)}`}
                      </span>
                    </button>
                  )}
                  {buyable.filter(c => !(upgradeOn && c === upg?.opt?.to)).map(code => {
                    const d = TRIAL_PACKAGES[code]
                    const on = buy.includes(code)
                    return (
                      <button key={code} type="button" aria-pressed={on} onClick={() => toggleBuy(code)} className="flex-1 min-w-[45%] py-2 rounded-xl text-xs font-700 border" style={chip(on)}>
                        {on ? '✓ ' : ''}{d.label} 구매
                        <span className={`block text-[10px] font-500 ${on ? 'text-white/80' : 'text-gray-400'}`}>{won(d.price)} · 베이직 {d.basic}+스페셜 {d.special}</span>
                      </button>
                    )
                  })}
                </div>
                {upgradeOn && <p className="text-[11px] text-gray-400">사용 기록은 그대로, 유효기간은 오늘부터 {TRIAL_PACKAGES[upg!.opt!.to].months}개월</p>}
              </section>
            )}

            {/* ③ 결제 */}
            <section className={card}>
              <p className={head}>③ 결제</p>
              <div className="space-y-1.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-gray-600">시술{trialMode ? ' (첫체험 차감)' : ''}</span>
                  {amountEdit === null ? (
                    <button type="button" onClick={() => setAmountEdit(String(serviceAuto))} className="text-gray-800 font-600 underline decoration-dotted decoration-gray-300 underline-offset-4">
                      {won(serviceAmount)}
                    </button>
                  ) : (
                    <input type="number" inputMode="numeric" autoFocus value={amountEdit} onChange={e => setAmountEdit(e.target.value)} aria-label="시술 금액"
                      className="w-32 text-right text-sm rounded-lg border border-brand-300 px-2 py-1 outline-none" />
                  )}
                </div>
                {lines.map(l => (
                  <div key={l.key} className="flex items-center justify-between gap-2">
                    <span className="text-gray-600">
                      {l.toggle && <input type="checkbox" checked={l.toggle.on} onChange={e => l.toggle!.set(e.target.checked)} className="w-4 h-4 mr-1.5 align-[-3px] accent-[#bc7659]" />}
                      {l.label}
                      {l.sub && <span className="block text-[11px] text-gray-400 ml-0.5">{l.sub}</span>}
                    </span>
                    <span className={`font-600 ${l.amount ? 'text-gray-800' : 'text-gray-300'}`}>{won(l.amount)}</span>
                  </div>
                ))}
                <div className="flex items-center justify-between border-t border-gray-100 pt-2">
                  <span className="font-700 text-gray-800">받을 금액</span>
                  <span className="text-lg font-800 text-brand-700">{won(total)}</span>
                </div>
              </div>

              {hasBalance && balance && total > 0 && (
                <label className="flex items-center justify-between rounded-xl bg-brand-50/60 px-3 py-2">
                  <span className="text-xs text-brand-700">
                    <span className="font-700">선불 사용</span> 잔액 {won(balance.cash + balance.bonus)}
                    {usePrepaid && <span className="block text-[11px] text-brand-600">실제 {won(split.cash)} + 보너스 {won(split.bonus)} 차감</span>}
                  </span>
                  <input type="checkbox" checked={usePrepaid} onChange={e => setUsePrepaid(e.target.checked)} className="w-4 h-4 accent-[#bc7659]" />
                </label>
              )}
              {split.other > 0 && (
                <div>
                  <p className="text-[11px] text-gray-500 mb-1">{usePrepaid && hasBalance ? `부족분 ${won(split.other)} ` : ''}결제수단</p>
                  <div className="flex gap-1.5">
                    {METHODS.map(m => (
                      <button key={m.value} type="button" onClick={() => setMethod(m.value)} className="flex-1 py-2 rounded-xl text-xs font-700 border" style={chip(method === m.value)}>{m.label}</button>
                    ))}
                  </div>
                </div>
              )}
              {referralBonus > 0 && referral?.referrer && (
                <p className="text-[11px] text-brand-600">🤝 소개자 {referral.referrer.name}님께 {won(referralBonus)} 적립</p>
              )}
              {memoOpen ? (
                <input className={inp} value={memo} onChange={e => setMemo(e.target.value)} placeholder="메모" autoFocus />
              ) : (
                <button type="button" onClick={() => setMemoOpen(true)} className="text-[11px] text-gray-400 underline">+ 메모</button>
              )}
            </section>
          </>
        )}

        {err && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{err}</p>}
        <button onClick={submit} disabled={saving || !loaded} className="w-full py-3.5 rounded-2xl text-base font-800 text-white disabled:opacity-40" style={{ background: '#7c9a7e' }}>
          {saving ? '처리 중...' : total > 0 ? `${won(total)} 받고 완료` : '결제 없이 완료'}
        </button>
      </div>
    </div>
  )
}
