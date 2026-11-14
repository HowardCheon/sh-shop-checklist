'use client'

import { useState, type ReactNode } from 'react'
import { addDays, dayOfWeek, isoToKst, kstNow } from '@/lib/booking/time'
import { LOG_PAGE_SIZE } from '@/lib/log-page'

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

/** 날짜 묶음 헤더: 오늘 / 어제 / 11월 12일 (목) — 올해가 아니면 연도 표시 */
export function dayLabel(date: string) {
  const today = kstNow().date
  if (date === today) return '오늘'
  if (date === addDays(today, -1)) return '어제'
  const [y, m, d] = date.split('-').map(Number)
  return `${y !== Number(today.slice(0, 4)) ? `${y}년 ` : ''}${m}월 ${d}일 (${WEEKDAYS[dayOfWeek(date)]})`
}

/** 목록 기록 시각 HH:mm */
export const timeOfIso = (iso: string) => isoToKst(iso).time

/**
 * 최신순 목록 + [더 보기] — 첫 페이지는 서버에서 받고, 이후는 마지막 id 를 커서로 30건씩.
 * query 는 추가 파라미터(필터 등) — 바뀌면 reset 으로 첫 페이지부터 다시 불러옴
 */
export function usePagedLog<T extends { id: number }>(endpoint: string, initial: T[]) {
  const [items, setItems] = useState(initial)
  const [hasMore, setHasMore] = useState(initial.length >= LOG_PAGE_SIZE)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)

  async function fetchPage(query: string, before: number | null) {
    setLoading(true)
    setError(false)
    try {
      const params = new URLSearchParams(query)
      if (before) params.set('before', String(before))
      const res = await fetch(`${endpoint}?${params}`)
      if (!res.ok) throw new Error()
      const { logs } = (await res.json()) as { logs: T[] }
      setItems(prev => (before ? [...prev, ...logs] : logs))
      setHasMore(logs.length >= LOG_PAGE_SIZE)
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  return {
    items, hasMore, loading, error,
    more: (query = '') => fetchPage(query, items.at(-1)?.id ?? null),
    reset: (query = '') => fetchPage(query, null),
  }
}

/** 날짜별로 묶어 헤더와 함께 렌더 (items 는 최신순) */
export function DayGroups<T>({ items, at, render }: { items: T[]; at: (item: T) => string; render: (item: T) => ReactNode }) {
  const groups: { date: string; rows: T[] }[] = []
  for (const item of items) {
    const date = isoToKst(at(item)).date
    const last = groups.at(-1)
    if (last?.date === date) last.rows.push(item)
    else groups.push({ date, rows: [item] })
  }
  return (
    <div className="space-y-3">
      {groups.map(g => (
        <section key={g.date}>
          <h3 className="sticky top-0 z-10 -mx-1 px-1 py-1 text-[11px] font-700 text-brand-600 bg-[var(--bg)]">
            {dayLabel(g.date)} <span className="font-500 text-gray-400">· {g.rows.length}건</span>
          </h3>
          <ul className="space-y-1.5">{g.rows.map(render)}</ul>
        </section>
      ))}
    </div>
  )
}

/** 목록 하단: [더 보기] / 불러오는 중 / 끝 */
export function MoreButton({ hasMore, loading, error, count, onMore }: { hasMore: boolean; loading: boolean; error: boolean; count: number; onMore: () => void }) {
  if (error) return <button onClick={onMore} className="w-full mt-3 py-2 text-xs font-600 text-red-500">불러오지 못했습니다 · 다시 시도</button>
  if (!hasMore) return count > 0 ? <p className="text-center text-[11px] text-gray-300 mt-4">— 처음 기록까지 모두 표시했습니다 —</p> : null
  return (
    <button onClick={onMore} disabled={loading}
      className="w-full mt-3 py-2 rounded-xl border border-brand-100 bg-white/85 text-xs font-600 text-brand-600 disabled:opacity-50">
      {loading ? '불러오는 중…' : `더 보기 (${LOG_PAGE_SIZE}건)`}
    </button>
  )
}
