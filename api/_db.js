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
create index if not exists deals_created on deals(created_at desc);
`;

export async function q(text, params) {
  const p = getPool();
  if (!ready) ready = p.query(SCHEMA).catch((e) => ((ready = null), Promise.reject(e)));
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
