import { connection } from 'next/server'
import { listSmsLogs } from '@/lib/sms-log'
import { listReservationLogs } from '@/lib/reservation-log'
import { LOG_PAGE_SIZE } from '@/lib/log-page'
import AdminClient, { type AdminTab } from './AdminClient'

// ?tab=sms → 보낸 문자, ?tab=history → 예약 이력, 기본은 가계부(화면에서 월별로 불러옴). 목록은 첫 페이지만 서버에서, 이후는 [더 보기]
export default async function AdminPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  await connection()
  const q = (await searchParams).tab
  const tab: AdminTab = q === 'sms' || q === 'history' ? q : 'ledger'
  const logs = tab === 'sms' ? await listSmsLogs(LOG_PAGE_SIZE).catch(() => []) : []
  const history = tab === 'history' ? await listReservationLogs().catch(() => []) : []
  return <AdminClient tab={tab} logs={logs} history={history} />
}
