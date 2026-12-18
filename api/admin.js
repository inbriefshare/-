// 관리자 화면 API (/admin 에서 호출)
// POST {action:"login", passcode, name} / {action:"logout"} / GET -> 로그인 상태
// POST {action:"quotePdf", ...}  견적서 PDF (권수·단가·할인율·택배비 지정)
import { createHash } from "node:crypto";
import { computeCustomQuote, ADMIN_PRODUCTS } from "./_business.js";
import { buildQuotePdf, buildSimpleQuotePdf } from "./_quotePdf.js";
import { checkPasscode, currentUser, loginCookie, logoutCookie } from "./_auth.js";
import { dbConfigured, q, upsertOrg } from "./_db.js";

// 거래 줄의 체크 칸. "done"(완료)을 체크하면 다른 칸과 상관없이 끝난 거래로 본다.
export const STEPS = ["quote", "confirm", "print", "ship", "paid", "doc_statement", "doc_invoice", "doc_cert", "doc_regno", "done"];

const DEAL_SQL = `select d.*, c.code as company_code, c.name as company_name, o.name as org_name, o.address as org_address, o.invoice_email as org_invoice_email,
  (select count(*) from org_notes n where n.org_id = o.id)::int as note_count,
  (select count(*) from deal_files f where f.deal_id = d.id)::int as file_count,
  exists(select 1 from deal_files f where f.deal_id = d.id and f.name ~ '고유번호|사업자') as has_regno_file,
  coalesce((select json_agg(x order by x.paid_on, x.id) from (select id, amount, paid_on, memo, created_by from payments where deal_id = d.id) x), '[]') as payments,
  coalesce((select json_agg(x order by x.plan_date, x.id) from (select id, amount, plan_date, issued_at, issued_by from invoices where deal_id = d.id) x), '[]') as invoices,
  coalesce((select json_agg(x order by x.created_at desc) from (select m.id, m.created_at, m.source, m.quote_no, m.qty, m.total, m.contract_amount, m.memo, m.merge_mode, m.merge_add, mo.name as org_name from deals m join orgs mo on mo.id = m.org_id where m.merged_into = d.id) x), '[]') as merged
  from deals d join orgs o on o.id = d.org_id left join companies c on c.id = d.company_id`;

// 청구 업체: id로 찾고, 없거나 DB가 없으면 기본 업체(A, 인브리프)
async function getCompany(id) {
  if (dbConfigured()) {
    const r = await q(`select * from companies where id = $1 or (code = 'A' and $1 = 0) order by (id = $1) desc limit 1`, [Number(id) || 0]);
    if (r.rows[0]) return r.rows[0];
  }
  return { id: 0, code: "A", layout: "standard", rules: {} };
}
const asSupplier = (c) =>
  c.layout === "standard" && c.id
    ? { company: c.name, brand: c.brand, regNo: c.reg_no, ceo: c.ceo, address: c.address, tel: c.tel, fax: c.fax, bank: c.bank, account: c.account, holder: c.holder }
    : undefined;
async function renderQuote({ company, quoteNo, customer, quote }) {
  const date = new Date();
  if (company.layout === "simple") return buildSimpleQuotePdf({ company, date, customer, quote, quoteNo });
  const stampPng = process.env.STAMP_PNG_BASE64 && company.code === "A" ? Buffer.from(process.env.STAMP_PNG_BASE64, "base64") : undefined;
  return buildQuotePdf({ quoteNo, date, customer, quote, stampPng, supplier: asSupplier(company) });
}

async function dealFields(body, user) {
  const company = await getCompany(body.companyId);
  const qty = {}, prices = {};
  for (const { id } of ADMIN_PRODUCTS) {
    qty[id] = Math.max(0, Math.floor(Number(body.qty?.[id]) || 0));
    const p = body.prices?.[id];
    if (p !== undefined && p !== null && p !== "") prices[id] = Number(p);
  }
  const shipping = body.shipping === "" || body.shipping === undefined || body.shipping === null ? null : Number(body.shipping);
  const quote = computeCustomQuote({ qty, prices, discountRate: body.discountRate, shipping: shipping ?? "", company });
  return {
    company_id: company.id || null,
    contact_name: clean(body.contactName, 30),
    phone: clean(body.phone, 30),
    email: clean(body.email, 300),
    qty,
    prices,
    color: body.color === "bw" ? "bw" : "color",
    discount_rate: quote.discountRate,
    shipping,
    total: quote.total,
    due_date: clean(body.dueDate, 30),
    memo: String(body.memo ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 4000),
    // 다음 할 일·기한, 계산서 발행 예정일 (날짜는 'YYYY-MM-DD' 글자로 둔다: 시간대 때문에 하루 밀리지 않게)
    todo: clean(body.todo, 100),
    todo_due: ymdOnly(body.todoDue),
    invoice_date: ymdOnly(body.invoiceDate),
    production: Boolean(body.production),
    contract_amount: body.contractAmount === "" || body.contractAmount === null || body.contractAmount === undefined || !(Number(body.contractAmount) >= 0) ? null : Math.floor(Number(body.contractAmount)),
    deal_type: ["pre", "post", "split"].includes(body.dealType) ? body.dealType : "",
    created_by: user.name,
  };
}

const MAX_FILE = 3 * 1024 * 1024;
const ymdOnly = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "");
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
    return res.status(200).json({ ok: true, user, configured: Boolean(process.env.ADMIN_PASSCODE), db: dbConfigured(), products: ADMIN_PRODUCTS, steps: STEPS });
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
    let quote, company;
    try {
      company = await getCompany(body.companyId);
      quote = computeCustomQuote({
        qty: body.qty,
        prices: body.prices,
        discountRate: body.discountRate,
        shipping: body.shipping,
        company,
      });
    } catch (e) {
      console.error("quotePdf", e.message);
      return res.status(400).json({ ok: false, message: "권수·단가·할인율·택배비를 확인해 주세요." });
    }
    if (quote.totalQty === 0) return res.status(400).json({ ok: false, message: "권수를 적어 주세요." });
    if (body.preview) return res.status(200).json({ ok: true, quote });
    const quoteNo = clean(body.quoteNo, 30) || quoteNumber(new Date());
    const customer = { org: clean(body.org, 60), name: clean(body.name, 30) };
    if (!customer.org) return res.status(400).json({ ok: false, message: "기관명을 적어 주세요." });
    if (company.layout === "simple" && !company.reg_no) return res.status(400).json({ ok: false, message: "청구 업체 옆 '업체 정보 관리'에서 이 업체의 사업자 정보를 먼저 등록해 주세요." });
    const pdf = await renderQuote({ company, quoteNo, customer, quote });
    let dealId = Number(body.dealId) || 0;
    if (dbConfigured()) {
      // 견적서를 만들면 그 기관의 진행 중 거래에 연결하고 '견적' 칸을 체크한다 (이미 체크돼 있으면 그대로)
      try {
        if (!dealId) {
          const r = await q(
            `select d.id from deals d join orgs o on o.id = d.org_id where o.name = $1 and d.ignored_at is null and d.merged_into is null and not (d.steps ? 'done') order by d.created_at desc limit 1`,
            [customer.org.replace(/\s+/g, " ").trim()],
          );
          dealId = r.rows[0]?.id || 0;
        }
        if (dealId) {
          const mark = JSON.stringify({ at: new Date().toISOString(), by: user.name });
          await q(`update deals set steps = jsonb_set(steps, '{quote}', $2::jsonb), updated_at = now() where id = $1 and not (steps ? 'quote')`, [dealId, mark]);
        }
      } catch (e) {
        console.error("quote link", e.message);
      }
      // 견적서 제작 이력: 만든 PDF를 그대로 남겨 나중에 같은 파일을 다시 받을 수 있게 한다
      await q(
        `insert into quote_log (quote_no, company_name, org, contact, qty, total, deal_id, pdf, created_by) values ($1,$2,$3,$4,$5,$6,(select id from deals where id = $7),$8,$9)`,
        [quoteNo, company.name || "인브리프", customer.org, customer.name, JSON.stringify(Object.fromEntries(quote.lines.map((l) => [l.id, l.qty]))), quote.total, dealId, pdf, user.name],
      ).catch((e) => console.error("quote_log", e.message));
    }
    return sendPdf(res, pdf, fileSafe(`견적서_${company.name || "인브리프"}_${customer.org}_${quoteNo}.pdf`));
  }

  if (["list", "createDeal", "updateDeal", "check", "org", "orgSearch", "addNote", "deleteNote", "deleteDeal", "companies", "saveCompany", "importSheet", "files", "uploadFile", "getFile", "deleteFile", "ignore", "star", "ball", "quoteLog", "quoteLogPdf", "addPayment", "deletePayment", "addInvoice", "issueInvoice", "deleteInvoice", "merge", "mergeMode", "unmerge", "chats", "chat", "importChats"].includes(body.action)) {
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

// 예전 시트에서 가져온 거래 정리 (인스턴스마다 한 번, 빈 칸만 채운다)
// - 권수는 있는데 금액이 0원인 거래: 정가 규칙으로 금액 계산
// - 담당자·연락처·이메일이 비어 있으면 메모 원문("담당자 이름 및 직책: 홍길동/010-…")에서 채움
let tidied = false;
const PHONE = /0\d{1,2}[-.\s]?\d{3,4}[-.\s]?\d{4}/;
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/;
export function memoFacts(memo) {
  const out = {};
  for (const seg of String(memo || "").split(/\n| · /)) {
    const m = /^([^:]{1,20}):\s*(.*)$/.exec(seg.trim());
    const key = m ? m[1].trim() : "";
    const val = m ? m[2].trim() : seg.trim();
    if (!out.phone && PHONE.test(val)) out.phone = PHONE.exec(val)[0];
    if (!out.email && EMAIL.test(val)) out.email = EMAIL.exec(val)[0];
    if (!out.name && /담당자 이름|성함|담당자명/.test(key)) {
      const n = val.split(/[\/,(·]/)[0].replace(PHONE, "").trim();
      if (/^[가-힣]{2,5}(\s?[가-힣]{1,6})?$/.test(n)) out.name = n;
    }
  }
  return out;
}
async function tidy() {
  if (tidied) return;
  tidied = true;
  try {
    const r = await q(`select d.id, d.qty, d.prices, d.discount_rate, d.shipping, d.total, d.memo, d.contact_name, d.phone, d.email, d.company_id from deals d where (d.total = 0 and d.qty <> '{}') or ((d.contact_name = '' or d.phone = '' or d.email = '') and d.memo <> '')`);
    for (const d of r.rows) {
      let total = d.total;
      const n = ADMIN_PRODUCTS.reduce((s, { id }) => s + (Number(d.qty?.[id]) || 0), 0);
      if (!total && n) {
        const company = await getCompany(d.company_id);
        total = computeCustomQuote({ qty: d.qty, prices: d.prices, discountRate: d.discount_rate, shipping: d.shipping ?? "", company }).total;
      }
      const f = memoFacts(d.memo);
      const name = d.contact_name || f.name || "";
      const phone = d.phone || f.phone || "";
      const email = d.email || f.email || "";
      if (total !== d.total || name !== d.contact_name || phone !== d.phone || email !== d.email) {
        await q(`update deals set total = $2, contact_name = $3, phone = $4, email = $5 where id = $1`, [d.id, total, name, phone, email]);
      }
    }
  } catch (e) {
    tidied = false;
    console.error("tidy", e.message);
  }
}

// 자동 체크 (이미 체크된 칸은 건드리지 않고, 사람이 푼 체크를 다시 채우지도 않도록 바뀐 순간에만 부른다)
// - 입금 합계 ≥ 확정 금액(없으면 견적 금액) → 입금
// - 나눠 발행한 계산서가 모두 발행 → 계산서 (거래명세표는 실제로 보낸 경우에만 사람이 따로 체크)
// - 발송·계산서·입금이 모두 끝나면 → 완료
async function autoSteps(id) {
  const r = await q(
    `select d.steps, coalesce(d.contract_amount, d.total) as amt, d.paid_amount,
       (select count(*) from invoices i where i.deal_id = d.id)::int as inv_n,
       (select count(*) from invoices i where i.deal_id = d.id and i.issued_at is not null)::int as inv_done
     from deals d where d.id = $1`,
    [id],
  );
  const d = r.rows[0];
  if (!d) return;
  const s = d.steps || {}, add = {}, mark = { at: new Date().toISOString(), by: "자동" };
  if (!s.paid && d.amt > 0 && d.paid_amount >= d.amt) add.paid = mark;
  if (!s.doc_invoice && d.inv_n > 0 && d.inv_done === d.inv_n) add.doc_invoice = mark;
  const has = (k) => s[k] || add[k];
  if (!s.done && has("ship") && has("doc_invoice") && has("paid")) add.done = mark;
  if (Object.keys(add).length) await q(`update deals set steps = steps || $2::jsonb, updated_at = now() where id = $1`, [id, JSON.stringify(add)]);
}
// 입금·계산서 내역이 바뀐 뒤: 입금 합계와 다음 계산서 예정일을 맞추고, 자동으로 체크했던 칸이 더는 맞지 않으면 푼다
async function afterMoney(dealId) {
  if (!dealId) return null;
  await q(
    `update deals d set paid_amount = coalesce((select sum(amount) from payments where deal_id = d.id), 0),
       invoice_date = coalesce((select min(plan_date) from invoices where deal_id = d.id and issued_at is null and plan_date <> ''), d.invoice_date)
     where d.id = $1`,
    [dealId],
  );
  await q(
    `update deals d set steps = steps - 'paid' where d.id = $1 and steps->'paid'->>'by' = '자동' and d.paid_amount < coalesce(d.contract_amount, d.total)`,
    [dealId],
  );
  await q(
    `update deals d set steps = steps - 'doc_invoice' where d.id = $1 and steps->'doc_invoice'->>'by' = '자동'
       and exists (select 1 from invoices i where i.deal_id = d.id and i.issued_at is null)`,
    [dealId],
  );
  await q(
    `update deals set steps = steps - 'done' where id = $1 and steps->'done'->>'by' = '자동' and not (steps ? 'ship' and steps ? 'doc_invoice' and steps ? 'paid')`,
    [dealId],
  );
  await autoSteps(dealId);
  const d = await q(`${DEAL_SQL} where d.id = $1`, [dealId]);
  return d.rows[0];
}

async function dataAction(body, user, res) {
  const id = Number(body.id) || 0;
  switch (body.action) {
    case "list": {
      await tidy();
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
    // 거래별 파일 (통장사본·계약서·받은 서류 등). Postgres에 그대로 저장, 로그인한 사람만 받을 수 있다.
    case "files": {
      // 합쳐진 거래에 올렸던 파일도 함께 보여 준다
      const r = await q(`select id, name, mime, size, uploaded_by, created_at from deal_files where deal_id = $1 or deal_id in (select id from deals where merged_into = $1) order by created_at`, [Number(body.dealId) || 0]);
      return res.status(200).json({ ok: true, files: r.rows });
    }
    case "uploadFile": {
      const data = Buffer.from(String(body.data || ""), "base64");
      if (!data.length) return res.status(400).json({ ok: false, message: "빈 파일입니다." });
      if (data.length > MAX_FILE) return res.status(400).json({ ok: false, message: "3MB 이하 파일만 올릴 수 있습니다." });
      const name = clean(body.name, 120).replace(/[\/\\]/g, "_") || "파일";
      const mime = /^[\w.+-]+\/[\w.+-]+$/.test(String(body.mime || "")) ? body.mime : "application/octet-stream";
      await q(`insert into deal_files (deal_id, name, mime, size, data, uploaded_by) values ($1,$2,$3,$4,$5,$6)`, [Number(body.dealId) || 0, name, mime, data.length, data, user.name]);
      const r = await q(`select id, name, mime, size, uploaded_by, created_at from deal_files where deal_id = $1 order by created_at`, [Number(body.dealId) || 0]);
      return res.status(200).json({ ok: true, files: r.rows });
    }
    case "getFile": {
      const r = await q(`select name, mime, data from deal_files where id = $1`, [id]);
      const f = r.rows[0];
      if (!f) return res.status(404).json({ ok: false, message: "파일이 없습니다." });
      res.setHeader("Content-Type", f.mime);
      res.setHeader("Content-Disposition", `attachment; filename="file"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.status(200).send(f.data);
    }
    case "deleteFile": {
      await q(`delete from deal_files where id = $1`, [id]);
      return res.status(200).json({ ok: true });
    }
    case "chats": {
      // 대화 목록: 최근 대화 순. q가 있으면 기관·담당자·연락처·이메일·대화 글에서 찾는다
      const term = clean(body.q, 60);
      const like = `%${term.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
      const r = await q(
        `select s.id, s.org, s.contact_name, s.phone, s.email, s.quote_no, m.started_at, m.last_at, m.msgs, m.first_q,
           (select d.id from deals d where s.quote_no <> '' and d.quote_no = s.quote_no limit 1) as deal_id
         from chat_sessions s
         join lateral (select min(at) as started_at, max(at) as last_at,
             sum((user_text <> '')::int + (bot_text <> '')::int + (sys_text <> '')::int)::int as msgs,
             (select f.user_text from chat_messages f where f.session_id = s.id and f.user_text <> '' order by f.at, f.id limit 1) as first_q
           from chat_messages where session_id = s.id) m on true
         where m.last_at is not null and ($1 = '' or s.org ilike $2 or s.contact_name ilike $2 or s.phone ilike $2 or s.email ilike $2 or s.quote_no ilike $2
           or exists (select 1 from chat_messages x where x.session_id = s.id and (x.user_text ilike $2 or x.bot_text ilike $2 or x.sys_text ilike $2)))
         order by m.last_at desc limit 1500`,
        [term, like],
      );
      return res.status(200).json({ ok: true, chats: r.rows });
    }
    case "chat": {
      // 대화 하나: id(대화번호) 또는 quoteNo(접수번호)로 찾는다
      const s = await q(
        `select s.*, (select d.id from deals d where s.quote_no <> '' and d.quote_no = s.quote_no limit 1) as deal_id
         from chat_sessions s where s.id = $1 or ($2 <> '' and s.quote_no = $2) order by (s.id = $1) desc limit 1`,
        [clean(body.id, 64), clean(body.quoteNo, 40)],
      );
      if (!s.rows[0]) return res.status(404).json({ ok: false, message: "대화 기록을 찾지 못했습니다." });
      const m = await q(`select id, at, user_text, bot_text, sys_text from chat_messages where session_id = $1 order by at, id`, [s.rows[0].id]);
      return res.status(200).json({ ok: true, chat: s.rows[0], messages: m.rows });
    }
    case "importChats": {
      const out = await importChats(body);
      return res.status(200).json({ ok: true, ...out });
    }
    case "importSheet": {
      const result = await importSheet(body, user);
      return res.status(200).json({ ok: true, ...result });
    }
    case "createDeal": {
      const orgName = clean(body.org, 60);
      if (!orgName) return res.status(400).json({ ok: false, message: "기관명을 적어 주세요." });
      const f = await dealFields(body, user);
      const org = await upsertOrg(orgName, { address: clean(body.address, 120), invoice_email: clean(body.invoiceEmail, 300) });
      const r = await q(
        `insert into deals (org_id, source, contact_name, phone, email, qty, prices, color, discount_rate, shipping, total, due_date, memo, created_by, company_id, todo, todo_due, invoice_date, production, contract_amount, deal_type)
         values ($1,'manual',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) returning id`,
        [org.id, f.contact_name, f.phone, f.email, f.qty, f.prices, f.color, f.discount_rate, f.shipping, f.total, f.due_date, f.memo, f.created_by, f.company_id, f.todo, f.todo_due, f.invoice_date, f.production, f.contract_amount, f.deal_type],
      );
      const d = await q(`${DEAL_SQL} where d.id = $1`, [r.rows[0].id]);
      return res.status(200).json({ ok: true, deal: d.rows[0] });
    }
    case "updateDeal": {
      const f = await dealFields(body, user);
      const old = (await q(`select contract_amount from deals where id = $1`, [id])).rows[0];
      if (body.org) {
        await q(`update orgs set address = $2, invoice_email = $3, updated_at = now() where id = (select org_id from deals where id = $1)`, [
          id,
          clean(body.address, 120),
          clean(body.invoiceEmail, 300),
        ]);
      }
      // 입금 금액은 '입금 내역'에서만 바뀐다 (여기서는 건드리지 않음)
      await q(
        `update deals set contact_name=$2, phone=$3, email=$4, qty=$5, prices=$6, color=$7, discount_rate=$8, shipping=$9, total=$10,
         due_date=$11, memo=$12, company_id=$13, todo=$14, todo_due=$15, invoice_date=$16, production=$17, contract_amount=$18, deal_type=$19, updated_at=now() where id=$1`,
        [id, f.contact_name, f.phone, f.email, f.qty, f.prices, f.color, f.discount_rate, f.shipping, f.total, f.due_date, f.memo, f.company_id, f.todo, f.todo_due, f.invoice_date, f.production, f.contract_amount, f.deal_type],
      );
      // 확정 금액을 바꿨을 때만 입금 자동 체크를 다시 본다 (사람이 푼 체크를 저장할 때마다 되살리지 않게)
      if (old && old.contract_amount !== f.contract_amount) await autoSteps(id);
      const d = await q(`${DEAL_SQL} where d.id = $1`, [id]);
      return res.status(200).json({ ok: true, deal: d.rows[0] });
    }
    case "check": {
      const step = String(body.step);
      if (!STEPS.includes(step)) return res.status(400).json({ ok: false, message: "invalid step" });
      if (body.value) {
        const mark = JSON.stringify({ at: new Date().toISOString(), by: user.name });
        await q(`update deals set steps = jsonb_set(steps, array[$2::text], $3::jsonb), updated_at = now() where id = $1`, [id, step, mark]);
        if (step !== "done") await autoSteps(id);
      } else {
        await q(`update deals set steps = steps - $2::text, updated_at = now() where id = $1`, [id, step]);
      }
      const d = await q(`${DEAL_SQL} where d.id = $1`, [id]);
      return res.status(200).json({ ok: true, deal: d.rows[0] });
    }
    // 무시: 지우지 않고 취소선만 긋는다. 진행 중·입금 대기·숫자에서 빠지고 '무시' 탭에서 되돌릴 수 있다.
    case "ignore": {
      await q(`update deals set ignored_at = case when $2 then now() else null end, ignored_by = case when $2 then $3 else null end, updated_at = now() where id = $1`, [id, Boolean(body.value), user.name]);
      const d = await q(`${DEAL_SQL} where d.id = $1`, [id]);
      return res.status(200).json({ ok: true, deal: d.rows[0] });
    }
    // 별표(관심 기관): 목록 맨 위에 올린다
    case "star": {
      await q(`update deals set starred_at = case when $2 then now() else null end, starred_by = case when $2 then $3 else null end where id = $1`, [id, Boolean(body.value), user.name]);
      const d = await q(`${DEAL_SQL} where d.id = $1`, [id]);
      return res.status(200).json({ ok: true, deal: d.rows[0] });
    }
    case "quoteLog": {
      const r = await q(`select id, quote_no, company_name, org, contact, qty, total, deal_id, created_by, created_at, pdf is not null as has_pdf from quote_log order by created_at desc limit 100`);
      return res.status(200).json({ ok: true, log: r.rows });
    }
    case "quoteLogPdf": {
      const r = await q(`select quote_no, company_name, org, pdf from quote_log where id = $1`, [id]);
      const l = r.rows[0];
      if (!l?.pdf) return res.status(404).json({ ok: false, message: "파일이 없습니다." });
      return sendPdf(res, l.pdf, fileSafe(`견적서_${l.company_name}_${l.org}_${l.quote_no}.pdf`));
    }
    // 공: 지금 누가 움직여야 하는지 (us 우리 / them 기관 / '' 없음). 바꾼 때부터 'N일째'를 센다.
    case "ball": {
      const v = ["us", "them"].includes(body.value) ? body.value : "";
      await q(`update deals set ball = $2, ball_at = case when $2 = '' then null else now() end, updated_at = now() where id = $1`, [id, v]);
      const d = await q(`${DEAL_SQL} where d.id = $1`, [id]);
      return res.status(200).json({ ok: true, deal: d.rows[0] });
    }
    // 입금 내역 (분할 입금). 합계가 확정 금액(없으면 견적 금액)에 닿으면 '입금'이 자동 체크된다.
    case "addPayment": {
      const dealId = Number(body.dealId) || 0;
      const amount = Math.floor(Number(body.amount) || 0);
      if (!amount) return res.status(400).json({ ok: false, message: "금액을 적어 주세요." });
      await q(`insert into payments (deal_id, amount, paid_on, memo, created_by) values ($1,$2,$3,$4,$5)`, [dealId, amount, ymdOnly(body.paidOn), clean(body.memo, 60), user.name]);
      return res.status(200).json({ ok: true, deal: await afterMoney(dealId) });
    }
    case "deletePayment": {
      const r = await q(`delete from payments where id = $1 returning deal_id`, [id]);
      return res.status(200).json({ ok: true, deal: await afterMoney(r.rows[0]?.deal_id) });
    }
    // 계산서 나눠 발행. 모두 발행되면 '계산서'가 자동 체크된다(거래명세표는 따로 체크).
    case "addInvoice": {
      const dealId = Number(body.dealId) || 0;
      await q(`insert into invoices (deal_id, amount, plan_date, created_by) values ($1,$2,$3,$4)`, [dealId, Math.max(0, Math.floor(Number(body.amount) || 0)), ymdOnly(body.planDate), user.name]);
      return res.status(200).json({ ok: true, deal: await afterMoney(dealId) });
    }
    case "issueInvoice": {
      const r = await q(`update invoices set issued_at = case when $2 then now() else null end, issued_by = case when $2 then $3 else null end where id = $1 returning deal_id`, [id, Boolean(body.value), user.name]);
      return res.status(200).json({ ok: true, deal: await afterMoney(r.rows[0]?.deal_id) });
    }
    case "deleteInvoice": {
      const r = await q(`delete from invoices where id = $1 returning deal_id`, [id]);
      return res.status(200).json({ ok: true, deal: await afterMoney(r.rows[0]?.deal_id) });
    }
    // 같은 기관 중복 거래 합치기: 지우지 않고 대표 거래의 '견적 이력'으로 숨긴다. 분리하면 그대로 돌아온다.
    case "merge": {
      const into = Number(body.into) || 0;
      const mode = body.mode === "sum" ? "sum" : "history";
      const r = await q(`select id, org_id, merged_into, merge_mode from deals where id = any($1)`, [[id, into]]);
      const a = r.rows.find((x) => x.id === id), b = r.rows.find((x) => x.id === into);
      // 이름이 조금 다른 같은 기관(띄어쓰기·괄호 지역명 등)도 합칠 수 있게 기관이 달라도 허용한다. 합쳐진 거래는 자기 기관 정보를 그대로 갖고 있다.
      if (!a || !b || id === into || b.merged_into) return res.status(400).json({ ok: false, message: "합칠 수 없는 거래입니다." });
      // 이미 다른 거래에 합산돼 있던 건이면 먼저 그 거래에서 뺀다
      if (a.merged_into) await undoSum(id, user?.name);
      await q(`update deals set merged_into = $2, updated_at = now() where merged_into = $1`, [id, into]);
      await q(`update deals set merged_into = $2, merge_mode = $3, merge_add = null, updated_at = now() where id = $1`, [id, into, mode]);
      if (mode === "sum") await applySum(id, into, user?.name);
      return res.status(200).json({ ok: true });
    }
    // 이미 합친 견적의 방식 바꾸기: 이력만 ↔ 권수 합산
    case "mergeMode": {
      const r = await q(`select id, merged_into, merge_mode from deals where id = $1`, [id]);
      const a = r.rows[0];
      if (!a?.merged_into) return res.status(400).json({ ok: false, message: "합쳐진 견적이 아닙니다." });
      const mode = body.mode === "sum" ? "sum" : "history";
      if ((a.merge_mode || "history") === mode) return res.status(200).json({ ok: true });
      if (mode === "sum") {
        await q(`update deals set merge_mode = 'sum', updated_at = now() where id = $1`, [id]);
        await applySum(id, a.merged_into, user?.name);
      } else {
        await undoSum(id, user?.name);
        await q(`update deals set merge_mode = 'history', updated_at = now() where id = $1`, [id]);
      }
      return res.status(200).json({ ok: true });
    }
    case "unmerge": {
      await undoSum(id, user?.name);
      await q(`update deals set merged_into = null, merge_mode = '', updated_at = now() where id = $1`, [id]);
      return res.status(200).json({ ok: true });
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
    case "companies": {
      const r = await q(`select * from companies order by sort, code`);
      return res.status(200).json({ ok: true, companies: r.rows });
    }
    case "saveCompany": {
      const c = body.company || {};
      const code = clean(c.code, 4).toUpperCase();
      const name = clean(c.name, 60);
      if (!code || !name) return res.status(400).json({ ok: false, message: "구분 기호와 상호를 적어 주세요." });
      const num = (v) => (v === "" || v === null || v === undefined ? undefined : Number(v));
      const rules = {
        prices: Object.fromEntries(["v1", "v2", "v3"].map((k) => [k, num(c.rules?.prices?.[k])]).filter(([, v]) => Number.isInteger(v) && v >= 0)),
        pages: Object.fromEntries(["v1", "v2", "v3"].map((k) => [k, num(c.rules?.pages?.[k])]).filter(([, v]) => Number.isInteger(v) && v > 0)),
      };
      for (const k of ["shipPerBox", "freeShipMinQty", "vatRate", "roundDownTo"]) {
        const v = num(c.rules?.[k]);
        if (Number.isFinite(v) && v >= 0) rules[k] = v;
      }
      const vals = [code, name, clean(c.brand, 60), clean(c.reg_no, 20), clean(c.ceo, 20), clean(c.address, 120), clean(c.tel, 30), clean(c.fax, 30), clean(c.bank, 20), clean(c.account, 40), clean(c.holder, 20), c.layout === "standard" ? "standard" : "simple", JSON.stringify(rules)];
      const r = id
        ? await q(`update companies set code=$2, name=$3, brand=$4, reg_no=$5, ceo=$6, address=$7, tel=$8, fax=$9, bank=$10, account=$11, holder=$12, layout=$13, rules=$14, updated_at=now() where id=$1 returning *`, [id, ...vals])
        : await q(`insert into companies (code, name, brand, reg_no, ceo, address, tel, fax, bank, account, holder, layout, rules, sort) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,(select coalesce(max(sort),0)+1 from companies)) returning *`, vals);
      return res.status(200).json({ ok: true, company: r.rows[0] });
    }
    case "deleteNote": {
      await q(`delete from org_notes where id = $1`, [id]);
      return res.status(200).json({ ok: true });
    }
  }
}

// ── 기존 구글 시트 가져오기 (한 번만 쓰는 기능)
// 시트에서 표를 복사해 붙여 넣으면 브라우저가 칸을 나눠 rows로 보낸다. 머리글 줄로 탭 종류를 알아낸다.
// 견적요청(챗봇) 탭 → 거래(접수번호로 중복 건너뜀), 수요 문의 탭 → 기관 메모(같은 내용이면 건너뜀).
const num = (v) => {
  const n = Number(String(v ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? Math.floor(n) : 0;
};
function kstTime(v) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(v || "").trim());
  if (!m) return null;
  const p2 = (x) => String(x).padStart(2, "0");
  return `${m[1]}-${p2(m[2])}-${p2(m[3])}T${p2(m[4])}:${m[5]}:${m[6] || "00"}+09:00`;
}
// 구글 시트 '대화목록'·'대화내용' 탭을 붙여 넣으면 채팅 기록으로 가져온다. 여러 번 해도 같은 줄은 한 번만 들어간다.
async function importChats(body) {
  const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 20000).map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "").trim()) : []));
  const hi = rows.findIndex((r) => r[0] === "대화번호");
  if (hi < 0) return { kind: "unknown" };
  const head = rows[hi];
  const col = (name) => head.findIndex((h) => h.replace(/\s+/g, "").startsWith(name));
  const sidOk = (v) => /^[a-zA-Z0-9-]{8,64}$/.test(v);
  const data = rows.slice(hi + 1).filter((r) => sidOk(r[0] || ""));

  if (head.some((h) => h.startsWith("첫 질문") || h.startsWith("메시지 수"))) {
    // 대화목록: 기관·담당자·연락처·이메일만 채운다 (대화 글은 대화내용 탭에서)
    const c = { org: col("소속"), name: col("담당자"), phone: col("연락처"), email: col("이메일") };
    const g = (r, k) => (c[k] >= 0 ? r[c[k]] || "" : "");
    const list = data.map((r) => ({ id: r[0], org: clean(g(r, "org"), 100), name: clean(g(r, "name"), 40), phone: clean(g(r, "phone").replace(/^'/, ""), 40), email: clean(g(r, "email"), 300) }));
    const r = await q(
      `insert into chat_sessions (id, org, contact_name, phone, email)
       select id, org, name, phone, email from jsonb_to_recordset($1::jsonb) as x(id text, org text, name text, phone text, email text)
       on conflict (id) do update set
         org = case when chat_sessions.org = '' then excluded.org else chat_sessions.org end,
         contact_name = case when chat_sessions.contact_name = '' then excluded.contact_name else chat_sessions.contact_name end,
         phone = case when chat_sessions.phone = '' then excluded.phone else chat_sessions.phone end,
         email = case when chat_sessions.email = '' then excluded.email else chat_sessions.email end`,
      [JSON.stringify(list)],
    );
    return { kind: "list", added: r.rowCount };
  }

  // 대화내용: 한 줄 = 한 번 주고받은 말. '■ 기관' 줄은 대화 머리라 건너뛰고, 견적 접수 줄은 안내 줄로 넣는다
  const c = { at: col("시각"), user: col("기관"), bot: col("챗봇") };
  const msgs = [];
  for (const r of data) {
    const at = kstTime(r[c.at]);
    const u = c.user >= 0 ? r[c.user] || "" : "";
    const b = c.bot >= 0 ? r[c.bot] || "" : "";
    if (!at || u.startsWith("■") || (!u && !b)) continue;
    const sys = !b && /^견적 요청 접수/.test(u);
    msgs.push({ sid: r[0], at, u: sys ? "" : u.slice(0, 4000), b: b.slice(0, 8000), s: sys ? u.slice(0, 2000) : "", qn: sys ? (/(Q-[\w-]+)/.exec(u) || [])[1] || "" : "" });
  }
  const json = JSON.stringify(msgs);
  await q(
    `insert into chat_sessions (id, quote_no)
     select sid, max(qn) from jsonb_to_recordset($1::jsonb) as x(sid text, qn text) group by sid
     on conflict (id) do update set quote_no = case when chat_sessions.quote_no = '' then excluded.quote_no else chat_sessions.quote_no end`,
    [json],
  );
  // 시트 기록 뒤로 이미 DB에 바로 남은 같은 말(앞뒤 2분 안)은 건너뛴다
  const r = await q(
    `insert into chat_messages (session_id, at, user_text, bot_text, sys_text, source)
     select x.sid, x.at, x.u, x.b, x.s, 'sheet' from jsonb_to_recordset($1::jsonb) as x(sid text, at timestamptz, u text, b text, s text)
     where not exists (select 1 from chat_messages m where m.session_id = x.sid and m.source = 'live'
       and m.user_text = x.u and m.sys_text = x.s and abs(extract(epoch from m.at - x.at)) < 120)
     on conflict (session_id, at, md5(user_text || '|' || bot_text || '|' || sys_text)) where source = 'sheet' do nothing`,
    [json],
  );
  return { kind: "log", added: r.rowCount, skipped: msgs.length - r.rowCount, sessions: new Set(msgs.map((m) => m.sid)).size };
}
async function importSheet(body, user) {
  const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 3000).map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "").trim()) : []));
  const hi = rows.findIndex((r) => r.includes("접수번호") || (r.includes("날짜") && r.includes("소속")));
  if (hi < 0) return { kind: "unknown", added: 0, skipped: 0 };
  const head = rows[hi];
  const col = (name) => head.findIndex((h) => h.replace(/\s+/g, "").startsWith(name.replace(/\s+/g, "")));
  const by = `${user} (시트 가져오기)`;
  let added = 0;
  let skipped = 0;

  if (head.includes("접수번호")) {
    const c = {
      at: col("접수시각"), no: col("접수번호"), org: col("소속"), name: col("담당자"), phone: col("연락처"), email: col("이메일"),
      v1: col("1권"), v2: col("2권"), v3: col("3권"), ship: col("배송비"), total: col("합계"), mail: col("메일 발송"), memo: col("문의사항"),
    };
    for (const r of rows.slice(hi + 1)) {
      const g = (k) => (c[k] >= 0 ? r[c[k]] || "" : "");
      const org = clean(g("org"), 60);
      const no = clean(g("no"), 40);
      if (!org || !no || org.includes("테스트")) { skipped++; continue; }
      const exists = await q(`select 1 from deals where quote_no = $1`, [no]);
      if (exists.rowCount) { skipped++; continue; }
      const o = await upsertOrg(org);
      const at = kstTime(g("at"));
      const steps = g("mail") === "발송" ? { quote: { at: at || new Date().toISOString(), by: "시트" } } : {};
      const ship = g("ship") === "" ? null : num(g("ship"));
      await q(
        `insert into deals (org_id, quote_no, source, contact_name, phone, email, qty, shipping, total, memo, steps, created_by, created_at, updated_at)
         values ($1,$2,'sheet',$3,$4,$5,$6,$7,$8,$9,$10,$11,coalesce($12::timestamptz, now()),now())`,
        [o.id, no, clean(g("name"), 40), clean(g("phone"), 40), clean(g("email"), 300),
         JSON.stringify({ v1: num(g("v1")), v2: num(g("v2")), v3: num(g("v3")) }), ship, num(g("total")),
         String(g("memo")).slice(0, 2000), JSON.stringify(steps), by, at],
      );
      added++;
    }
    return { kind: "quote", added, skipped };
  }

  // 수요 문의: 줄마다 기관 메모 + 거래 한 건. 칸 이름이 있는 앞쪽은 "이름: 값"으로, 머리글 없는 뒤쪽 칸은 비고로 붙인다.
  // 거래는 줄 내용으로 만든 번호(S-…)로 중복을 막고, 같은 기관의 7일 안 거래(챗봇 접수 등)가 있으면 만들지 않는다.
  const iOrg = col("소속");
  const iDate = col("날짜");
  let last = { y: 2025, m: 8, d: 1 };
  let dealsAdded = 0;
  for (const r of rows.slice(hi + 1)) {
    const org = clean(r[iOrg], 60);
    if (!org || !/[가-힣A-Za-z]/.test(org)) { skipped++; continue; }
    last = sheetDate(r[iDate], last);
    const parts = [];
    r.forEach((v, i) => {
      if (!v || i === iOrg || v === "0") return;
      const h = head[i] && head[i].trim();
      parts.push(h ? `${h}: ${v}` : v);
    });
    const text = `[수요 문의 시트] ${parts.join(" · ")}`.slice(0, 2000);
    const o = await upsertOrg(org);
    const dup = await q(`select 1 from org_notes where org_id = $1 and body = $2`, [o.id, text]);
    if (!dup.rowCount) {
      await q(`insert into org_notes (org_id, author, body) values ($1, $2, $3)`, [o.id, by, text]);
      added++;
    }

    const key = "S-" + createHash("sha1").update(r.join("\t")).digest("hex").slice(0, 10).toUpperCase();
    const at = `${last.y}-${String(last.m).padStart(2, "0")}-${String(last.d).padStart(2, "0")}T12:00:00+09:00`;
    const exists = await q(
      `select 1 from deals where quote_no = $1 or (org_id = $2 and source <> 'sheet_demand' and abs(extract(epoch from (created_at - $3::timestamptz))) < 7*86400)`,
      [key, o.id, at],
    );
    if (exists.rowCount) continue;
    const g = (name) => { const i = col(name); return i >= 0 ? r[i] || "" : ""; };
    const qty = sheetQty(g("종류"), g("필요 권수"));
    const all = r.join(" ");
    const stamp = { at, by: "시트" };
    const steps = {};
    if (/견적/.test(all) || g("금액")) steps.quote = stamp;
    if (/결재\s*확인|계약/.test(all)) steps.confirm = stamp;
    if (/(배송|발송)\s*완료/.test(all)) steps.ship = stamp;
    if (/입금/.test(all) && !/입금\s*(확인\s*)?필요|입금\s*확인\s*후|이후\s*입금/.test(all)) steps.paid = stamp;
    let total = 0;
    if (qty.v1 + qty.v2 + qty.v3 > 0) total = computeCustomQuote({ qty }).total;
    await q(
      `insert into deals (org_id, quote_no, source, contact_name, phone, email, qty, total, memo, steps, created_by, created_at, updated_at)
       values ($1,$2,'sheet_demand',$3,$4,$5,$6,$7,$8,$9,$10,$11,now())`,
      [o.id, key, clean(r[iOrg + 1], 40), clean([r[iOrg + 2], /@/.test(r[iOrg + 3] || "") ? "" : r[iOrg + 3]].filter(Boolean).join(" / "), 60),
       clean(/@/.test(r[iOrg + 3] || "") ? r[iOrg + 3] : "", 300),
       JSON.stringify(qty), total, text.replace("[수요 문의 시트] ", "").slice(0, 1000), JSON.stringify(steps), by, at],
    );
    dealsAdded++;
  }
  return { kind: "demand", added, dealsAdded, skipped };
}

// 시트의 제각각인 날짜("2025. 8. 11", "8.12", "25.12.03", "261123", "20261207", "5/20")를 읽는다. 빈 칸·연도 없음은 앞 줄을 따른다.
function sheetDate(v, last) {
  const s = String(v || "").trim();
  const digits = s.replace(/\D/g, "");
  let y = last.y, m, d;
  if (/^\d{8}$/.test(s)) [y, m, d] = [+digits.slice(0, 4), +digits.slice(4, 6), +digits.slice(6, 8)];
  else if (/^\d{6}$/.test(s)) [y, m, d] = [2000 + +digits.slice(0, 2), +digits.slice(2, 4), +digits.slice(4, 6)];
  else {
    const p = s.split(/[^0-9]+/).filter(Boolean).map(Number);
    if (p.length >= 3) [y, m, d] = [p[0] < 100 ? 2000 + p[0] : p[0], p[1], p[2]];
    else if (p.length === 2) [m, d] = p;
    else return last;
  }
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return last;
  return { y, m, d };
}

// "1권 800권 / 2권 800권", "각 50권"(종류 1,2,3), "552권"(종류 1권) 같은 글에서 권수를 뽑는다. 못 읽으면 0으로 두고 메모에 원문이 남는다.
function sheetQty(kind, need) {
  const qty = { v1: 0, v2: 0, v3: 0 };
  const n = (x) => Number(String(x).replace(/,/g, "")) || 0;
  const both = `${kind} ${need}`;
  let hit = false;
  for (const src of [String(need), both]) {
    for (const m of src.matchAll(/([123])\s*권\s*[\/:]?\s*(\d[\d,]*)/g)) {
      if (n(m[2]) >= 5) { qty[`v${m[1]}`] += n(m[2]); hit = true; }
    }
    if (hit) return qty;
  }
  const kinds = [...new Set((String(kind).match(/[123]/g) || []))];
  const each = /각\s*(\d[\d,]*)/.exec(both);
  const first = /(\d[\d,]*)/.exec(String(need));
  const num = each ? n(each[1]) : first ? n(first[1]) : 0;
  if (!num || num > 20000) return qty;
  if (!kinds.length) qty.v1 = num;
  else for (const k of kinds) qty[`v${k}`] = num;
  return qty;
}

// ── 견적 합산: 합친 견적의 권수·금액을 대표 거래에 더하고(확정 금액이 있으면 그것에도), 더한 값과 원래 견적번호를 메모에 남긴다.
const QTY_KEYS = ["v1", "v2", "v3", "b1", "b2", "b3"];
const QTY_LABEL = { v1: "1권", v2: "2권", v3: "3권", b1: "흑백 1권", b2: "흑백 2권", b3: "흑백 3권" };
const qtyLine = (qty) => QTY_KEYS.filter((k) => qty?.[k]).map((k) => `${QTY_LABEL[k]} ${qty[k]}`).join(", ") || "0권";
const wonStr = (n) => Number(n || 0).toLocaleString("ko-KR");
const todayKst = () => new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" }).format(new Date()).replace(/\.\s?/g, "/").replace(/\/$/, "");
async function addMemoLine(dealId, line) {
  await q(`update deals set memo = case when memo = '' then $2 else memo || E'\n' || $2 end, updated_at = now() where id = $1`, [dealId, line]);
}
async function applySum(id, into, user) {
  const r = await q(`select id, quote_no, qty, total, contract_amount, created_at from deals where id = $1`, [id]);
  const m = r.rows[0];
  if (!m) return;
  const qty = Object.fromEntries(QTY_KEYS.filter((k) => m.qty?.[k]).map((k) => [k, Number(m.qty[k]) || 0]));
  const add = { qty, total: Number(m.total) || 0, contract: m.contract_amount ?? Number(m.total) ?? 0 };
  const p = (await q(`select qty, total, contract_amount from deals where id = $1`, [into])).rows[0];
  const pq = { ...(p.qty || {}) };
  for (const k in qty) pq[k] = (Number(pq[k]) || 0) + qty[k];
  const addContract = p.contract_amount != null;
  await q(`update deals set qty = $2, total = total + $3, contract_amount = case when contract_amount is null then null else contract_amount + $4 end, updated_at = now() where id = $1`, [into, pq, add.total, add.contract]);
  await q(`update deals set merge_add = $2 where id = $1`, [id, { ...add, contract: addContract ? add.contract : 0 }]);
  await addMemoLine(into, `[합산 ${todayKst()} ${user || ""}] ${m.quote_no ? `견적번호 ${m.quote_no} · ` : ""}${qtyLine(qty)} · ${wonStr(add.total)}원을 이 거래에 더함 (원 견적은 견적 이력에 보관)`);
}
async function undoSum(id, user) {
  const r = await q(`select id, quote_no, merged_into, merge_mode, merge_add from deals where id = $1`, [id]);
  const m = r.rows[0];
  if (!m?.merged_into || m.merge_mode !== "sum" || !m.merge_add) return;
  const add = m.merge_add;
  const p = (await q(`select qty from deals where id = $1`, [m.merged_into])).rows[0];
  const pq = { ...(p?.qty || {}) };
  for (const k in add.qty || {}) pq[k] = Math.max(0, (Number(pq[k]) || 0) - (Number(add.qty[k]) || 0));
  await q(`update deals set qty = $2, total = greatest(0, total - $3), contract_amount = case when contract_amount is null then null else greatest(0, contract_amount - $4) end, updated_at = now() where id = $1`, [m.merged_into, pq, Number(add.total) || 0, Number(add.contract) || 0]);
  await q(`update deals set merge_add = null where id = $1`, [id]);
  await addMemoLine(m.merged_into, `[합산 해제 ${todayKst()} ${user || ""}] ${m.quote_no ? `견적번호 ${m.quote_no} · ` : ""}${qtyLine(add.qty)} · ${wonStr(add.total)}원을 이 거래에서 뺌`);
}
