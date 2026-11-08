-- 네이버 예약 동기화 (2026-11-08) — biz_auto 가 네이버 예약 메일을 읽어 예약으로 넣음(source='naver')
-- 실행: node scripts/run-sql.mjs docs/sql/2026-11-08-naver-booking.sql
alter table sh_shop_reservations add column if not exists naver_booking_id text;
create unique index if not exists sh_shop_reservations_naver_booking_id_key
  on sh_shop_reservations (naver_booking_id) where naver_booking_id is not null;
