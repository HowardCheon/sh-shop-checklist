'use client'

import { useState } from 'react'
import Link from 'next/link'
import { dayOfWeek, isoToKst } from '@/lib/booking/time'
import type { ReservationLog, ReservationLogActor } from '@/lib/reservation-log'
import { DayGroups, MoreButton, timeOfIso, usePagedLog } from './paged-log'

const ACTION: Record<string, { label: string; cls: string }> = {
  created: { label: '신규', cls: 'bg-brand-50 text-brand-600' },
  updated: { label: '변경', cls: 'bg-amber-50 text-amber-700' },
  cancelled: { label: '취소', cls: 'bg-red-50 text-red-500' },
  completed: { label: '완료', cls: 'bg-emerald-50 text-emerald-700' },
  deleted: { label: '삭제', cls: 'bg-gray-100 text-gray-500' },
}
const ACTOR: Record<ReservationLogActor, { label: string; cls: string }> = {
  admin: { label: '관리자', cls: 'border-gray-200 text-gray-500' },
  customer: { label: '홈페이지', cls: 'border-sky-200 text-sky-700' },
  naver: { label: '네이버', cls: 'border-green-200 text-green-700' },
}
const FILTERS: { key: ReservationLogActor | ''; label: string }[] = [
  { key: '', label: '전체' }, { key: 'admin', label: '관리자' }, { key: 'customer', label: '홈페이지' }, { key: 'naver', label: '네이버' },
]
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

/** 예약 일시: 11/20(목) 13:00 */
const fmtStart = (iso: string) => {
  const { date, time } = isoToKst(iso)
  const [, m, d] = date.split('-').map(Number)
  return `${m}/${d}(${WEEKDAYS[dayOfWeek(date)]}) ${time}`
}
/** 기록 문구 속 ISO 시각(2026-11-23T02:30:00.000Z)을 11/23 11:30 로, 상태 코드·null 을 한글로 */
const ISO_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/g
const STATUS_KO: Record<string, string> = { scheduled: '예약', completed: '완료', cancelled: '취소' }
const prettify = (text: string) => text
  .replace(ISO_RE, iso => { const { date, time } = isoToKst(iso); const [, m, d] = date.split('-').map(Number); return `${m}/${d} ${time}` })
  .replace(/상태 변경 → (\w+)/g, (_, s: string) => `상태 변경 → ${STATUS_KO[s] ?? s}`)
  .replace(/\bnull\b/g, '미지정')
  .replace(/,\s*$/, '')

/* ── 관리자 > 예약 이력: 홈페이지·관리자·네이버 예약 처리 기록, 최신순 30건씩 ── */
export default function ReservationLogList({ initial }: { initial: ReservationLog[] }) {
  const [actor, setActor] = useState<ReservationLogActor | ''>('')
  const [open, setOpen] = useState<number | null>(null)
  const { items, hasMore, loading, error, more, reset } = usePagedLog('/api/admin/reservation-logs', initial)
  const query = actor ? `actor=${actor}` : ''

  function pick(next: ReservationLogActor | '') {
    if (next === actor) return
    setActor(next)
    setOpen(null)
    reset(next ? `actor=${next}` : '')
  }

  return (
    <div>
      <div className="flex items-baseline justify-between mb-2">
        <h2 className="font-serif text-base font-extrabold text-brand-700">예약 이력</h2>
        <p className="text-[11px] text-gray-400">최신순 · 문자 발송은 보낸 문자 탭</p>
      </div>
      <div className="flex gap-1.5 mb-3">
        {FILTERS.map(f => (
          <button key={f.key} onClick={() => pick(f.key)}
            className={`px-3 py-0.5 rounded-full text-[11px] font-600 border ${actor === f.key ? 'bg-brand-500 border-brand-500 text-white' : 'bg-white/85 border-brand-100 text-brand-600'}`}>
            {f.label}
          </button>
        ))}
      </div>

      {items.length === 0 ? (
        <p className="text-sm text-gray-400 text-center py-10">{loading ? '불러오는 중…' : '예약 이력이 없습니다'}</p>
      ) : (
        <DayGroups items={items} at={l => l.changed_at} render={l => {
          const a = ACTION[l.action] ?? { label: l.action, cls: 'bg-gray-100 text-gray-500' }
          const who = ACTOR[l.actor] ?? ACTOR.admin
          const r = l.reservation
          const desc = prettify(l.description ?? '')
          const expanded = open === l.id
          return (
            <li key={l.id} className="rounded-xl border border-brand-100 bg-white/85 px-3 py-2">
              {/* 텍스트 드래그 선택 중이면 펼침/접힘 토글 안 함 */}
              <div role="button" tabIndex={0} onClick={() => { if (!window.getSelection()?.toString()) setOpen(expanded ? null : l.id) }}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(expanded ? null : l.id) } }}
                className="w-full text-left cursor-pointer select-text">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] text-gray-400 shrink-0">{timeOfIso(l.changed_at)}</span>
                  <span className={`text-[10px] font-700 px-2 py-0.5 rounded-full shrink-0 ${a.cls}`}>{a.label}</span>
                  <span className={`text-[10px] font-600 px-1.5 py-px rounded border shrink-0 ${who.cls}`}>{who.label}</span>
                  {r && <span className="text-sm font-600 text-gray-800">{r.customer_name}</span>}
                  {r && <span className={`ml-auto text-[11px] shrink-0 ${r.status === 'cancelled' ? 'text-gray-300 line-through' : 'text-gray-500'}`}>{fmtStart(r.start_at)}</span>}
                </div>
                <p className={`text-xs text-gray-500 mt-1 ${expanded ? 'whitespace-pre-line' : 'truncate'}`}>
                  {r?.product_name && <span className="text-gray-700">{r.product_name} · </span>}{desc}
                </p>
              </div>
              {expanded && r && (
                <Link href={`/?date=${isoToKst(r.start_at).date}&open=${l.reservation_id}`} className="inline-block mt-1.5 text-[11px] font-600 text-brand-500 underline">
                  예약 보기 ›
                </Link>
              )}
            </li>
          )
        }} />
      )}
      <MoreButton hasMore={hasMore} loading={loading} error={error} count={items.length} onMore={() => more(query)} />
    </div>
  )
}
