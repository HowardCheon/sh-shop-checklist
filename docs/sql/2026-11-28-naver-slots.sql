-- 네이버 예약 칸 자동 마감 (2026-11-28) — 홈페이지·관리자 예약 시간을 네이버 '간단예약관리' 칸에서 자동으로 닫음
-- 실행: node scripts/run-sql.mjs docs/sql/2026-11-28-naver-slots.sql

-- 파트너센터 로그인 쿠키 (NID_AUT, NID_SES) — 한 행만. scripts/naver-login.mjs 가 저장
create table if not exists sh_shop_naver_session (
  id int primary key default 1 check (id = 1),
  cookie text not null,
  updated_at timestamptz not null default now(),
  ok_at timestamptz,          -- 마지막 성공 호출
  error text,                 -- 마지막 실패 사유 (성공하면 null)
  alerted_at timestamptz      -- 재로그인 알림 보낸 시각 (반복 알림 방지)
);
alter table sh_shop_naver_session enable row level security;

-- 우리가 닫은 네이버 칸 (정각 'HH:00') — 원장님이 직접 끈 칸은 여기에 없으므로 다시 열지 않음
create table if not exists sh_shop_naver_closures (
  date date not null,
  time text not null check (time ~ '^([01][0-9]|2[0-3]):00$'),
  created_at timestamptz not null default now(),
  primary key (date, time)
);
alter table sh_shop_naver_closures enable row level security;
