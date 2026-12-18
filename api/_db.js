// 운영 DB (Vercel에 연결한 Neon Postgres). 환경변수 DATABASE_URL.
// 표는 처음 쓸 때 자동으로 만든다.
import pg from "pg";

let pool;
let ready;

export function dbConfigured() {
  return Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL);
}

function getPool() {
  if (!pool) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    const local = /localhost|127\.0\.0\.1/.test(url);
    pool = new pg.Pool({ connectionString: url, max: 3, ssl: local ? false : { rejectUnauthorized: false } });
  }
  return pool;
}

const SCHEMA = `
create table if not exists orgs (
  id serial primary key,
  name text not null unique,
  address text not null default '',
  invoice_email text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists org_notes (
  id serial primary key,
  org_id int not null references orgs(id) on delete cascade,
  author text not null default '',
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists org_notes_org on org_notes(org_id, created_at desc);
create table if not exists deals (
  id serial primary key,
  org_id int not null references orgs(id),
  quote_no text unique,
  source text not null default 'manual',
  contact_name text not null default '',
  phone text not null default '',
  email text not null default '',
  qty jsonb not null default '{}',
  prices jsonb not null default '{}',
  color text not null default 'color',
  discount_rate numeric not null default 0,
  shipping int,
  total int not null default 0,
  due_date text not null default '',
  memo text not null default '',
  steps jsonb not null default '{}',
  paid_amount int not null default 0,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists deals_org on deals(org_id);
create table if not exists companies (
  id serial primary key,
  code text not null unique,
  name text not null,
  brand text not null default '',
  reg_no text not null default '',
  ceo text not null default '',
  address text not null default '',
  tel text not null default '',
  fax text not null default '',
  bank text not null default '',
  account text not null default '',
  holder text not null default '',
  layout text not null default 'simple',
  rules jsonb not null default '{}',
  sort int not null default 0,
  updated_at timestamptz not null default now()
);
alter table deals add column if not exists company_id int references companies(id);
alter table deals add column if not exists ignored_at timestamptz;
alter table deals add column if not exists ignored_by text;
create index if not exists deals_created on deals(created_at desc);
create table if not exists deal_files (
  id serial primary key,
  deal_id int not null references deals(id) on delete cascade,
  name text not null,
  mime text not null default 'application/octet-stream',
  size int not null,
  data bytea not null,
  uploaded_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists deal_files_deal on deal_files(deal_id);
alter table deals add column if not exists starred_at timestamptz;
alter table deals add column if not exists starred_by text;
create table if not exists quote_log (
  id serial primary key,
  quote_no text not null default '',
  company_name text not null default '',
  org text not null default '',
  contact text not null default '',
  qty jsonb not null default '{}',
  total int not null default 0,
  deal_id int references deals(id) on delete set null,
  pdf bytea,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
alter table deals add column if not exists ball text not null default '';
alter table deals add column if not exists ball_at timestamptz;
alter table deals add column if not exists production boolean not null default false;
alter table deals add column if not exists todo text not null default '';
alter table deals add column if not exists todo_due text not null default '';
alter table deals add column if not exists invoice_date text not null default '';
create index if not exists quote_log_created on quote_log(created_at desc);
-- 3순위: 확정 금액(계약 금액, 비면 견적 금액), 거래 유형, 중복 거래 합치기(지우지 않고 대표 거래 아래로 숨김)
alter table deals add column if not exists contract_amount int;
alter table deals add column if not exists deal_type text not null default '';
alter table deals add column if not exists merged_into int references deals(id) on delete set null;
-- 합칠 때 '권수 합산(같이 진행)'이면 sum, '이력만'이면 history(예전 합치기는 비어 있음 = 이력만). 합산한 권수·금액은 merge_add에 남겨 분리 때 그대로 뺀다.
alter table deals add column if not exists merge_mode text not null default '';
alter table deals add column if not exists merge_add jsonb;
create table if not exists payments (
  id serial primary key,
  deal_id int not null references deals(id) on delete cascade,
  amount int not null,
  paid_on text not null default '',
  memo text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists payments_deal on payments(deal_id);
create table if not exists invoices (
  id serial primary key,
  deal_id int not null references deals(id) on delete cascade,
  amount int not null default 0,
  plan_date text not null default '',
  issued_at timestamptz,
  issued_by text,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists invoices_deal on invoices(deal_id);
-- 챗봇 대화 기록 (구글 시트 '대화목록'·'대화내용'과 같은 내용. 시트는 백업으로 계속 쓴다)
create table if not exists chat_sessions (
  id text primary key,
  org text not null default '',
  contact_name text not null default '',
  phone text not null default '',
  email text not null default '',
  quote_no text not null default '',
  created_at timestamptz not null default now()
);
create table if not exists chat_messages (
  id serial primary key,
  session_id text not null references chat_sessions(id) on delete cascade,
  at timestamptz not null default now(),
  user_text text not null default '',
  bot_text text not null default '',
  sys_text text not null default '',
  source text not null default 'live'
);
create index if not exists chat_messages_session on chat_messages(session_id, at);
create unique index if not exists chat_messages_sheet_uniq on chat_messages(session_id, at, md5(user_text || '|' || bot_text || '|' || sys_text)) where source = 'sheet';
-- 예전 '입금된 금액' 칸 값은 입금 내역 한 줄로 옮긴다 (값은 그대로 두고, 내역이 하나도 없을 때만)
insert into payments (deal_id, amount, memo, created_by)
  select id, paid_amount, '예전 입금 금액 칸', '' from deals d where paid_amount > 0 and not exists (select 1 from payments p where p.deal_id = d.id);
-- 청구 업체는 인브리프(A)만 쓴다 (이용헌, 2026-12-10). 예전에 넣었던 B·C를 지우고 그 업체로 잡힌 거래는 기본(A)으로 돌린다.
update deals set company_id = null where company_id in (select id from companies where code in ('B','C') and name in ('KPC 프린팅','트래블고고'));
delete from companies where code in ('B','C') and name in ('KPC 프린팅','트래블고고');
`;

// 기본 업체(A): 지금 견적서에 쓰는 인브리프 커뮤니케이션 정보로 처음 한 번 채운다
async function seed(p) {
  const { SUPPLIER } = await import("./_business.js");
  await p.query(
    `insert into companies (code, name, brand, reg_no, ceo, address, tel, fax, bank, account, holder, layout, sort)
     values ('A', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'standard', 0) on conflict (code) do nothing`,
    [SUPPLIER.company, SUPPLIER.brand, SUPPLIER.regNo, SUPPLIER.ceo, SUPPLIER.address, SUPPLIER.tel, SUPPLIER.fax, SUPPLIER.bank, SUPPLIER.account, SUPPLIER.holder],
  );
}

export async function q(text, params) {
  const p = getPool();
  if (!ready) ready = p.query(SCHEMA).then(() => seed(p)).catch((e) => ((ready = null), Promise.reject(e)));
  await ready;
  return p.query(text, params);
}

// 기관 이름으로 찾고 없으면 만든다 (이름 앞뒤 공백·연속 공백 정리)
export async function upsertOrg(name, extra = {}) {
  const n = String(name).replace(/\s+/g, " ").trim();
  const r = await q(
    `insert into orgs (name, address, invoice_email) values ($1, $2, $3)
     on conflict (name) do update set
       address = case when excluded.address <> '' then excluded.address else orgs.address end,
       invoice_email = case when excluded.invoice_email <> '' then excluded.invoice_email else orgs.invoice_email end,
       updated_at = now()
     returning *`,
    [n, extra.address || "", extra.invoice_email || ""],
  );
  return r.rows[0];
}

// 챗봇 대화 한 턴(또는 견적 접수 같은 안내 줄)을 남긴다. 실패해도 챗봇 답에는 영향 없음.
export async function logChat({ sessionId, user = "", bot = "", sys = "", form, quoteNo = "" }) {
  if (!dbConfigured() || !sessionId || sessionId === "unknown") return false;
  const f = form || {};
  const s = (v, n) => String(v ?? "").trim().slice(0, n);
  try {
    await q(
      `insert into chat_sessions (id, org, contact_name, phone, email, quote_no) values ($1, $2, $3, $4, $5, $6)
       on conflict (id) do update set
         org = case when excluded.org <> '' then excluded.org else chat_sessions.org end,
         contact_name = case when excluded.contact_name <> '' then excluded.contact_name else chat_sessions.contact_name end,
         phone = case when excluded.phone <> '' then excluded.phone else chat_sessions.phone end,
         email = case when excluded.email <> '' then excluded.email else chat_sessions.email end,
         quote_no = case when excluded.quote_no <> '' then excluded.quote_no else chat_sessions.quote_no end`,
      [sessionId, s(f.org, 100), s(f.name, 40), s(f.phone, 40), s(f.email, 300), s(quoteNo, 40)],
    );
    await q(`insert into chat_messages (session_id, user_text, bot_text, sys_text) values ($1, $2, $3, $4)`, [sessionId, s(user, 4000), s(bot, 8000), s(sys, 2000)]);
    return true;
  } catch (e) {
    console.error("chat db log failed", e.message);
    return false;
  }
}
