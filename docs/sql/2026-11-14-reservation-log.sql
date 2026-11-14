-- 관리자 > 예약 이력 (2026-11-14)
-- 1) 처리 주체: admin(관리자) / customer(홈페이지) / naver(네이버 예약 동기화). 관리자 라우트는 기본값 admin 으로 기록
alter table sh_shop_reservation_history add column if not exists actor text not null default 'admin';
do $$ begin if not exists (select 1 from pg_constraint where conname = 'sh_shop_reservation_history_actor_check') then
  alter table sh_shop_reservation_history add constraint sh_shop_reservation_history_actor_check check (actor in ('admin', 'customer', 'naver')); end if; end $$;

-- 기존 기록은 문구로 주체 채움 (홈페이지: '외부 예약…', 네이버: '네이버 예약…')
update sh_shop_reservation_history set actor = 'customer' where actor = 'admin' and description like '외부 예약%';
update sh_shop_reservation_history set actor = 'naver' where actor = 'admin' and description like '네이버 예약%';

-- 2) 예약을 삭제해도 이력은 남김 (cascade → set null), 삭제 기록용 action 'deleted'
alter table sh_shop_reservation_history drop constraint if exists sh_shop_reservation_history_reservation_id_fkey;
alter table sh_shop_reservation_history add constraint sh_shop_reservation_history_reservation_id_fkey
  foreign key (reservation_id) references sh_shop_reservations(id) on delete set null;

-- 3) 예약 상세의 이력 조회용 (reservation_id) 인덱스 — 목록은 PK(id) 역순 커서로 읽음
create index if not exists sh_shop_reservation_history_reservation_idx on sh_shop_reservation_history(reservation_id, changed_at);
