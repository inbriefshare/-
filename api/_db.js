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
`;

// 기본 업체(A): 지금 견적서에 쓰는 인브리프 커뮤니케이션 정보로 처음 한 번 채운다
async function seed(p) {
  const { SUPPLIER } = await import("./_business.js");
  await p.query(
    `insert into companies (code, name, brand, reg_no, ceo, address, tel, fax, bank, account, holder, layout, sort)
     values ('A', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'standard', 0) on conflict (code) do nothing`,
    [SUPPLIER.company, SUPPLIER.brand, SUPPLIER.regNo, SUPPLIER.ceo, SUPPLIER.address, SUPPLIER.tel, SUPPLIER.fax, SUPPLIER.bank, SUPPLIER.account, SUPPLIER.holder],
  );
  // B·C: 사용자가 운영하는 업체. 사용자가 준 엑셀 견적서 양식의 사업자 정보와 단가 규칙 (2026-12-10)
  for (const c of OWN_COMPANIES) {
    await p.query(
      `insert into companies (code, name, reg_no, ceo, address, layout, rules, sort)
       values ($1, $2, $3, $4, $5, 'simple', $6, $7) on conflict (code) do nothing`,
      [c.code, c.name, c.reg_no, c.ceo, c.address, JSON.stringify(c.rules), c.sort],
    );
  }
}

const OWN_COMPANIES = [
  {
    code: "B",
    name: "KPC 프린팅",
    reg_no: "658-12-00535",
    ceo: "공문섭",
    address: "경기도 고양시 일산동구 장항로 226-44",
    sort: 1,
    rules: { prices: { v1: 7500 }, pages: { v1: 140, v2: 96, v3: 96 }, shipPerBox: 15000, freeShipMinQty: 0, vatRate: 10, roundDownTo: 10000 },
  },
  {
    code: "C",
    name: "트래블고고",
    reg_no: "351-43-00491",
    ceo: "이나영",
    address: "경기 고양시 덕양구 향동로 217, A동 402호",
    sort: 2,
    rules: { prices: { v1: 7430, v2: 5000, v3: 5000 }, pages: { v1: 140, v2: 96, v3: 96 }, shipPerBox: 0, freeShipMinQty: 0, vatRate: 0, roundDownTo: 0 },
  },
];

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
