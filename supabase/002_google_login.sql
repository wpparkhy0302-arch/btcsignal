-- BTC Signal AI: 구글 로그인 회원제 (2026-12-11)
create table if not exists members (
  user_id            uuid primary key references auth.users(id) on delete cascade,
  email              text not null unique,
  name               text,
  created_at         timestamptz default now(),
  last_seen_at       timestamptz,
  demo_views         int default 0,
  plan               text,
  expires_at         timestamptz,
  status             text default 'active',      -- active | suspended
  source             text,                        -- payment | admin | code
  consent_version    text,
  consent_at         timestamptz,
  consent_marketing  boolean default false,
  note               text
);
create table if not exists admins (
  email text primary key
);
create table if not exists pending_grants (       -- 아직 가입 안 한 이메일에 미리 지급
  id         uuid primary key default gen_random_uuid(),
  email      text not null,
  months     int not null,
  plan       text,
  created_at timestamptz default now()
);
create table if not exists redeem_codes (
  code       text primary key,
  months     int not null,
  note       text,
  created_at timestamptz default now(),
  used_by    uuid references members(user_id) on delete set null,
  used_email text,
  used_at    timestamptz
);
create table if not exists orders (
  order_id   text primary key,
  user_id    uuid references members(user_id) on delete set null,
  email      text,
  plan       text not null,
  months     int not null,
  amount     numeric,
  created_at timestamptz default now(),
  payment_id text unique,
  paid_at    timestamptz,
  status     text default 'created'
);
create index if not exists idx_members_expires on members(expires_at);
create index if not exists idx_pending_email on pending_grants(email);

-- 서비스 키로만 접근 (RLS 켜고 정책 없음)
alter table members        enable row level security;
alter table admins         enable row level security;
alter table pending_grants enable row level security;
alter table redeem_codes   enable row level security;
alter table orders         enable row level security;

insert into admins(email) values ('dety0302@gmail.com') on conflict do nothing;

-- 트레이딩 스타일 설정 (온보딩)
alter table members add column if not exists experience text;
alter table members add column if not exists coins text[];
alter table members add column if not exists trade_style text;
alter table members add column if not exists leverage text;
alter table members add column if not exists goal text;
alter table members add column if not exists onboarded_at timestamptz;
