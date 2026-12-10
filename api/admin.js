// 관리자 화면 API (/admin 에서 호출)
// POST {action:"login", passcode, name} / {action:"logout"} / GET -> 로그인 상태
// POST {action:"quotePdf", ...}  견적서 PDF (권수·단가·할인율·택배비 지정)
// POST {action:"rfqPdf", ...}    다른 업체에 보낼 견적 요청서 PDF (가격 없음)
import { computeCustomQuote, PRODUCTS } from "./_business.js";
import { buildQuotePdf, buildRfqPdf, buildCompareTablePdf } from "./_quotePdf.js";
import { checkPasscode, currentUser, loginCookie, logoutCookie } from "./_auth.js";
import { dbConfigured, q, upsertOrg } from "./_db.js";

// 거래 줄의 체크 칸. 서류는 세 가지를 모두 체크해야 끝난다.
export const STEPS = ["quote", "confirm", "print", "ship", "paid", "doc_statement", "doc_invoice", "doc_cert"];

const DEAL_SQL = `select d.*, o.name as org_name, o.address as org_address, o.invoice_email as org_invoice_email,
  (select count(*) from org_notes n where n.org_id = o.id)::int as note_count
  from deals d join orgs o on o.id = d.org_id`;

function dealFields(body, user) {
  const qty = {}, prices = {};
  for (const id of ["v1", "v2", "v3"]) {
    qty[id] = Math.max(0, Math.floor(Number(body.qty?.[id]) || 0));
    const p = body.prices?.[id];
    if (p !== undefined && p !== null && p !== "") prices[id] = Number(p);
  }
  const shipping = body.shipping === "" || body.shipping === undefined || body.shipping === null ? null : Number(body.shipping);
  const quote = computeCustomQuote({ qty, prices, discountRate: body.discountRate, shipping: shipping ?? "" });
  return {
    contact_name: clean(body.contactName, 30),
    phone: clean(body.phone, 30),
    email: clean(body.email, 100),
    qty,
    prices,
    color: body.color === "bw" ? "bw" : "color",
    discount_rate: quote.discountRate,
    shipping,
    total: quote.total,
    due_date: clean(body.dueDate, 30),
    memo: String(body.memo ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 1000),
    created_by: user.name,
  };
}

const clean = (v, max) => String(v ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
const fileSafe = (s) => s.replace(/[\/\\:*?"<>|]/g, "_");

function quoteNumber(date) {
  const d = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(date)
    .replace(/-/g, "");
  return `Q-${d}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

// 로그인 시도 제한 (인스턴스당, IP당 10분에 10회)
const tries = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (tries.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  list.push(now);
  tries.set(ip, list);
  return list.length > 10;
}

function sendPdf(res, pdf, name) {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="quote.pdf"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).send(pdf);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const user = currentUser(req);
  if (req.method === "GET") {
    return res.status(200).json({ ok: true, user, configured: Boolean(process.env.ADMIN_PASSCODE), db: dbConfigured(), products: PRODUCTS, steps: STEPS });
  }
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const body = req.body || {};

  if (body.action === "login") {
    const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
    if (tooMany(ip)) return res.status(429).json({ ok: false, message: "잠시 후 다시 시도해 주세요." });
    const name = clean(body.name, 20);
    if (!name) return res.status(400).json({ ok: false, message: "이름을 적어 주세요." });
    if (!checkPasscode(String(body.passcode || ""))) {
      return res.status(401).json({ ok: false, message: "비밀번호가 맞지 않습니다." });
    }
    res.setHeader("Set-Cookie", loginCookie(name));
    return res.status(200).json({ ok: true, user: { name } });
  }
  if (body.action === "logout") {
    res.setHeader("Set-Cookie", logoutCookie);
    return res.status(200).json({ ok: true });
  }

  if (!user) return res.status(401).json({ ok: false, message: "로그인이 필요합니다." });

  if (body.action === "quotePdf") {
    let quote;
    try {
      quote = computeCustomQuote({
        qty: body.qty,
        prices: body.prices,
        discountRate: body.discountRate,
        shipping: body.shipping,
      });
    } catch {
      return res.status(400).json({ ok: false, message: "권수·단가·할인율·택배비를 확인해 주세요." });
    }
    if (quote.totalQty === 0) return res.status(400).json({ ok: false, message: "권수를 적어 주세요." });
    if (body.preview) return res.status(200).json({ ok: true, quote });
    const date = new Date();
    const quoteNo = clean(body.quoteNo, 30) || quoteNumber(date);
    const customer = { org: clean(body.org, 60), name: clean(body.name, 30) };
    if (!customer.org) return res.status(400).json({ ok: false, message: "기관명을 적어 주세요." });
    const stampPng = process.env.STAMP_PNG_BASE64 ? Buffer.from(process.env.STAMP_PNG_BASE64, "base64") : undefined;
    const pdf = await buildQuotePdf({ quoteNo, date, customer, quote, stampPng });
    return sendPdf(res, pdf, fileSafe(`견적서_${customer.org}_${quoteNo}.pdf`));
  }

  if (body.action === "comparePdf") {
    let ours;
    const others = [];
    try {
      ours = computeCustomQuote({ qty: body.qty, prices: body.prices, discountRate: body.discountRate, shipping: body.shipping });
      for (const o of (Array.isArray(body.others) ? body.others : []).slice(0, 2)) {
        others.push({
          label: clean(o.label, 20) || `비교 ${others.length + 1}`,
          q: computeCustomQuote({ qty: body.qty, prices: o.prices, discountRate: 0, shipping: o.shipping }),
        });
      }
    } catch {
      return res.status(400).json({ ok: false, message: "권수·단가·택배비를 확인해 주세요." });
    }
    if (ours.totalQty === 0) return res.status(400).json({ ok: false, message: "권수를 적어 주세요." });
    if (!others.length) return res.status(400).json({ ok: false, message: "비교 기준을 하나 이상 적어 주세요." });
    const pdf = await buildCompareTablePdf({ date: new Date(), project: clean(body.org, 60), ours, others });
    return sendPdf(res, pdf, fileSafe(`가격비교표_내부용_${clean(body.org, 60) || "검토"}.pdf`));
  }

  if (body.action === "rfqPdf") {
    const items = [];
    for (const p of PRODUCTS) {
      const n = Number(body.qty?.[p.id]) || 0;
      if (!Number.isInteger(n) || n < 0 || n > 100000) return res.status(400).json({ ok: false, message: "권수를 확인해 주세요." });
      if (n > 0) {
        const pages = Number(body.pages?.[p.id]) || (p.id === "v1" ? 135 : 92);
        const color = body.color === "bw" ? "흑백" : "컬러";
        items.push({ name: p.name.replace(/\s*\(.+\)$/, ""), spec: `A4, ${pages}p, ${color}, 무선제본`, qty: n });
      }
    }
    if (!items.length) return res.status(400).json({ ok: false, message: "권수를 적어 주세요." });
    const vendor = clean(body.vendor, 40);
    const pdf = await buildRfqPdf({
      vendor,
      date: new Date(),
      project: clean(body.project, 60),
      items,
      dueDate: clean(body.dueDate, 30),
      note: clean(body.note, 200),
    });
    return sendPdf(res, pdf, fileSafe(`견적요청서_${vendor || "업체"}.pdf`));
  }

  if (["list", "createDeal", "updateDeal", "check", "org", "orgSearch", "addNote", "deleteNote", "deleteDeal"].includes(body.action)) {
    if (!dbConfigured()) return res.status(503).json({ ok: false, message: "DB가 아직 연결되지 않았습니다." });
    try {
      return await dataAction(body, user, res);
    } catch (e) {
      console.error("admin data error", body.action, e.message);
      const msg = /invalid/.test(e.message) ? "권수·단가·할인율·택배비를 확인해 주세요." : "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
      return res.status(400).json({ ok: false, message: msg });
    }
  }

  return res.status(400).json({ ok: false, message: "invalid action" });
}

async function dataAction(body, user, res) {
  const id = Number(body.id) || 0;
  switch (body.action) {
    case "list": {
      const r = await q(`${DEAL_SQL} order by d.created_at desc limit 2000`);
      return res.status(200).json({ ok: true, deals: r.rows });
    }
    case "orgSearch": {
      const term = clean(body.q, 40);
      if (!term) return res.status(200).json({ ok: true, orgs: [] });
      const r = await q(
        `select o.*, (select row_to_json(x) from (select contact_name, phone, email from deals where org_id = o.id order by created_at desc limit 1) x) as last_contact
         from orgs o where o.name ilike $1 order by o.updated_at desc limit 8`,
        [`%${term.replace(/[%_]/g, "")}%`],
      );
      return res.status(200).json({ ok: true, orgs: r.rows });
    }
    case "createDeal": {
      const orgName = clean(body.org, 60);
      if (!orgName) return res.status(400).json({ ok: false, message: "기관명을 적어 주세요." });
      const f = dealFields(body, user);
      const org = await upsertOrg(orgName, { address: clean(body.address, 120), invoice_email: clean(body.invoiceEmail, 100) });
      const r = await q(
        `insert into deals (org_id, source, contact_name, phone, email, qty, prices, color, discount_rate, shipping, total, due_date, memo, created_by)
         values ($1,'manual',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
        [org.id, f.contact_name, f.phone, f.email, f.qty, f.prices, f.color, f.discount_rate, f.shipping, f.total, f.due_date, f.memo, f.created_by],
      );
      const d = await q(`${DEAL_SQL} where d.id = $1`, [r.rows[0].id]);
      return res.status(200).json({ ok: true, deal: d.rows[0] });
    }
    case "updateDeal": {
      const f = dealFields(body, user);
      if (body.org) {
        await q(`update orgs set address = $2, invoice_email = $3, updated_at = now() where id = (select org_id from deals where id = $1)`, [
          id,
          clean(body.address, 120),
          clean(body.invoiceEmail, 100),
        ]);
      }
      const paid = Math.max(0, Math.floor(Number(body.paidAmount) || 0));
      await q(
        `update deals set contact_name=$2, phone=$3, email=$4, qty=$5, prices=$6, color=$7, discount_rate=$8, shipping=$9, total=$10,
         due_date=$11, memo=$12, paid_amount=$13, updated_at=now() where id=$1`,
        [id, f.contact_name, f.phone, f.email, f.qty, f.prices, f.color, f.discount_rate, f.shipping, f.total, f.due_date, f.memo, paid],
      );
      const d = await q(`${DEAL_SQL} where d.id = $1`, [id]);
      return res.status(200).json({ ok: true, deal: d.rows[0] });
    }
    case "check": {
      const step = String(body.step);
      if (!STEPS.includes(step)) return res.status(400).json({ ok: false, message: "invalid step" });
      if (body.value) {
        const mark = JSON.stringify({ at: new Date().toISOString(), by: user.name });
        await q(`update deals set steps = jsonb_set(steps, array[$2::text], $3::jsonb), updated_at = now() where id = $1`, [id, step, mark]);
      } else {
        await q(`update deals set steps = steps - $2::text, updated_at = now() where id = $1`, [id, step]);
      }
      const d = await q(`${DEAL_SQL} where d.id = $1`, [id]);
      return res.status(200).json({ ok: true, deal: d.rows[0] });
    }
    case "deleteDeal": {
      await q(`delete from deals where id = $1`, [id]);
      return res.status(200).json({ ok: true });
    }
    case "org": {
      const o = await q(`select * from orgs where id = $1`, [id]);
      if (!o.rows[0]) return res.status(404).json({ ok: false, message: "기관을 찾지 못했습니다." });
      const notes = await q(`select * from org_notes where org_id = $1 order by created_at desc`, [id]);
      const deals = await q(`${DEAL_SQL} where d.org_id = $1 order by d.created_at desc`, [id]);
      return res.status(200).json({ ok: true, org: o.rows[0], notes: notes.rows, deals: deals.rows });
    }
    case "addNote": {
      const text = String(body.body ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 2000);
      if (!text) return res.status(400).json({ ok: false, message: "메모를 적어 주세요." });
      const r = await q(`insert into org_notes (org_id, author, body) values ($1, $2, $3) returning *`, [id, user.name, text]);
      return res.status(200).json({ ok: true, note: r.rows[0] });
    }
    case "deleteNote": {
      await q(`delete from org_notes where id = $1`, [id]);
      return res.status(200).json({ ok: true });
    }
  }
}
