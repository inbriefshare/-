// 재고관리(book-inventory) DB 읽기 전용 연결. 환경변수 INVENTORY_DATABASE_URL
// (Vercel에서 재고관리 Neon 저장소를 이 프로젝트에 'INVENTORY' 접두어로 연결하면 생긴다).
// 여기서는 출고 기록을 읽기만 하고, 재고관리 DB에는 아무것도 쓰지 않는다.
import pg from "pg";

let pool;
const url = () => process.env.INVENTORY_DATABASE_URL || process.env.INVENTORY_POSTGRES_URL || "";
export const invConfigured = () => Boolean(url());

function getPool() {
  if (!pool) {
    const u = url();
    pool = new pg.Pool({ connectionString: u, max: 2, ssl: /localhost|127\.0\.0\.1/.test(u) ? false : { rejectUnauthorized: false } });
  }
  return pool;
}

// 워크북(1·2·3권) 출고 기록을 한 번 보낸 묶음 단위로 모은다.
// 묶음 = 같은 전표(batch_id), 전표가 없던 예전 기록은 같은 날·같은 거래처 비고.
export async function workbookShipments() {
  const r = await getPool().query(
    `select t.id, to_char(t.tx_date, 'YYYY-MM-DD') as date, i.name, t.qty, coalesce(t.note, '') as note, t.batch_id::text as batch
     from transactions t join items i on i.id = t.item_id
     where t.type = 'out' and t.voided_at is null and i.name ~ '안전\\s*워크북\\s*[123]\\s*권'
     order by t.tx_date, t.id`,
  );
  const map = new Map();
  for (const t of r.rows) {
    const vol = /([123])\s*권/.exec(t.name)?.[1];
    const note = t.note.trim();
    const key = t.batch ? `b:${t.batch}` : `d:${t.date}|${note}`;
    if (!map.has(key)) map.set(key, { key, date: t.date, note, qty: { v1: 0, v2: 0, v3: 0 } });
    map.get(key).qty[`v${vol}`] += t.qty;
  }
  return [...map.values()];
}
