import { describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
import { menuBaseName, naverKey, parseNaverSyncInput } from '../naver-sync'

describe('naver-sync 입력', () => {
  it('메뉴명에서 [구분]과 (분) 표기를 뗀다', () => {
    expect(menuBaseName('[페이셜] 플라즈마 관리 (80분)')).toBe('플라즈마 관리')
    expect(menuBaseName('전신관리')).toBe('전신관리')
  })
  it('형식 검사와 기본값', () => {
    expect(parseNaverSyncInput({ action: 'x', date: '2026-11-10', time: '14:00' })).toBeTypeOf('string')
    expect(parseNaverSyncInput({ action: 'upsert', date: '2026-11-10', time: '25:00' })).toBeTypeOf('string')
    expect(parseNaverSyncInput({ action: 'upsert', naverId: ' 123 ', date: '2026-11-10', time: '14:00', durationMin: 80 }))
      .toEqual({ action: 'upsert', naverId: '123', date: '2026-11-10', time: '14:00', durationMin: 80, menu: null, name: null, phone: null })
  })
  it('예약번호가 없으면 날짜·시간을 키로', () => {
    expect(naverKey({ naverId: null, date: '2026-11-10', time: '14:00' })).toBe('dt:2026-11-10T14:00')
  })
})
