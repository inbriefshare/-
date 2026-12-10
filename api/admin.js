// 관리자 화면 API (/admin 에서 호출)
// POST {action:"login", passcode, name} / {action:"logout"} / GET -> 로그인 상태
// POST {action:"quotePdf", ...}  견적서 PDF (권수·단가·할인율·택배비 지정)
// POST {action:"rfqPdf", ...}    다른 업체에 보낼 견적 요청서 PDF (가격 없음)
import { computeCustomQuote, PRODUCTS } from "./_business.js";
import { buildQuotePdf, buildRfqPdf } from "./_quotePdf.js";
import { checkPasscode, currentUser, loginCookie, logoutCookie } from "./_auth.js";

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
    return res.status(200).json({ ok: true, user, configured: Boolean(process.env.ADMIN_PASSCODE), products: PRODUCTS });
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

  return res.status(400).json({ ok: false, message: "invalid action" });
}
