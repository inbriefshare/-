const $ = (s) => document.querySelector(s);
const won = (n) => Number(n || 0).toLocaleString("ko-KR");
let PRODUCTS = [];
let COMPANIES = [];
let Q_COMPANY = 0;

async function api(body) {
  const r = await fetch("/api/admin", {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  return r;
}
function showErr(el, msg) {
  el.textContent = msg || "";
  el.hidden = !msg;
}
async function download(body, errEl, btn) {
  showErr(errEl, "");
  btn.disabled = true;
  try {
    const r = await api(body);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) return location.reload();
      return showErr(errEl, j.message || "문서를 만들지 못했습니다.");
    }
    const cd = r.headers.get("Content-Disposition") || "";
    const m = /filename\*=UTF-8''([^;]+)/.exec(cd);
    const name = m ? decodeURIComponent(m[1]) : "document.pdf";
    const url = URL.createObjectURL(await r.blob());
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } finally {
    btn.disabled = false;
  }
}

// ── 화면 전환
function go(view) {
  document.querySelectorAll(".nav button").forEach((b) => b.setAttribute("aria-current", b.dataset.view === view ? "page" : "false"));
  document.querySelectorAll("[data-page]").forEach((p) => (p.hidden = p.dataset.page !== view));
  $("#title").textContent = document.querySelector(`.nav [data-view="${view}"]`).textContent;
  if (view === "quote") loadQuoteLog();
  if (view === "chats") loadChats();
}
document.querySelectorAll(".nav button").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));

// ── 로그인
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await api({ action: "login", name: $("#login-name").value, passcode: $("#login-pass").value });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return showErr($("#login-err"), j.message || "로그인하지 못했습니다.");
  location.reload();
});
$("#logout").addEventListener("click", async () => {
  await api({ action: "logout" });
  location.reload();
});

// ── 견적서
// 컬러판(v1~3)·흑백판(b1~3)
const COLOR = () => PRODUCTS.filter((p) => p.id[0] === "v");
const BW = () => PRODUCTS.filter((p) => p.id[0] === "b");
const shortName = (p) => p.name.replace(/\s*\(.+\)$/, "").replace("사례와 활동으로 알아보는 ", "");
function quoteInput() {
  const qty = {}, prices = {};
  for (const p of PRODUCTS) {
    qty[p.id] = Number($(`#q-qty-${p.id}`).value) || 0;
    const v = $(`#q-price-${p.id}`).value;
    if (v !== "" && Number(v) !== p.price) prices[p.id] = Number(v);
  }
  return {
    org: $("#q-org").value,
    name: $("#q-name").value,
    qty,
    prices,
    discountRate: Number($("#q-discount").value) || 0,
    shipping: $("#q-ship").value === "" ? "" : Number($("#q-ship").value),
    quoteNo: $("#q-no").value,
    companyId: Q_COMPANY,
  };
}
let timer;
function refreshQuote() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const input = quoteInput();
    const facts = $("#q-facts");
    if (!Object.values(input.qty).some((n) => n > 0)) {
      facts.innerHTML = "<div><dt>권수를 적으면 합계가 나옵니다</dt><dd></dd></div>";
      $("#q-ship-hint").textContent = "";
      for (const p of PRODUCTS) $(`#q-amt-${p.id}`).textContent = "";
      return;
    }
    const r = await api({ action: "quotePdf", preview: true, ...input });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return showErr($("#q-err"), j.message);
    showErr($("#q-err"), "");
    const q = j.quote;
    for (const p of PRODUCTS) {
      const l = q.lines.find((x) => x.id === p.id);
      $(`#q-amt-${p.id}`).textContent = l ? won(l.amount) : "";
    }
    $("#q-tax-hint").textContent = q.vatRate ? `부가세 ${q.vatRate}%가 붙는 업체입니다. 할인은 도서 금액에만 적용됩니다.` : "도서는 면세라 부가세가 붙지 않습니다. 할인은 도서 금액에만 적용됩니다.";
    $("#q-ship-hint").textContent = `규칙대로면 ${q.suggestedShipping ? won(q.suggestedShipping) + "원 (" + q.boxes + "박스)" : "무료"}`;
    facts.innerHTML = [
      ["총 권수", `${won(q.totalQty)}권`],
      ["도서 금액", `${won(q.itemsTotal)}원`],
      q.discount ? [`할인 ${q.discountRate}%`, `-${won(q.discount)}원`] : null,
      ["택배비", q.shipping ? `${won(q.shipping)}원` : "무료"],
      q.vat ? [`부가세 ${q.vatRate}%`, `${won(q.vat)}원`] : null,
      q.roundAdj ? ["단수 절사", `-${won(q.roundAdj)}원`] : null,
    ]
      .filter(Boolean)
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join("") + `<div class="total"><dt>합계</dt><dd>${won(q.total)}원</dd></div>`;
  }, 250);
}
$("#quote-form").addEventListener("input", refreshQuote);
$("#quote-form").addEventListener("submit", (e) => {
  e.preventDefault();
  download({ action: "quotePdf", ...quoteInput() }, $("#q-err"), $("#q-download")).then(() => {
    loadQuoteLog();
    loadDeals();
  });
});

// ── 견적서 제작 이력
async function loadQuoteLog() {
  if (!$("#qlog-rows")) return;
  const r = await api({ action: "quoteLog" });
  const j = await r.json().catch(() => ({}));
  const log = j.log || [];
  $("#qlog-empty").hidden = log.length > 0;
  $("#qlog-rows").innerHTML = log
    .map(
      (l) => `<tr><td>${fullDate(l.created_at)}</td><td>${esc(l.org)}</td><td>${esc(l.contact)}</td><td class="num">${qtyText(l)}</td><td class="num">${won(l.total)}</td><td>${esc(l.quote_no)}</td><td>${esc(l.created_by)}</td>
      <td class="c">${l.has_pdf ? `<button type="button" class="link" data-log="${l.id}">PDF 받기</button>` : ""}</td></tr>`,
    )
    .join("");
}
$("#qlog-rows").addEventListener("click", (e) => {
  const b = e.target.closest("[data-log]");
  if (b) download({ action: "quoteLogPdf", id: Number(b.dataset.log) }, $("#qlog-err"), b);
});

// ── 청구 업체 선택
function companyPrice(c, p) {
  return c?.rules?.prices?.[p.id] ?? p.price;
}
function renderCompanyPicker() {
  // 업체가 하나뿐이면 고를 것 없이 이름만 보여 준다
  $("#q-company").classList.toggle("seg", COMPANIES.length > 1);
  if (COMPANIES.length <= 1) return ($("#q-company").innerHTML = `<span style="font-size:14px">${esc(COMPANIES[0]?.name || "인브리프 커뮤니케이션")}</span>`);
  $("#q-company").innerHTML = COMPANIES.map(
    (c) => `<button type="button" data-id="${c.id}" aria-pressed="${c.id === Q_COMPANY}">${esc(c.code)} · ${esc(c.name)}</button>`,
  ).join("");
}
$("#q-company").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  Q_COMPANY = Number(b.dataset.id);
  const c = COMPANIES.find((x) => x.id === Q_COMPANY);
  for (const p of PRODUCTS) $(`#q-price-${p.id}`).value = companyPrice(c, p);
  renderCompanyPicker();
  refreshQuote();
});
async function loadCompanies() {
  const r = await api({ action: "companies" });
  const j = await r.json().catch(() => ({}));
  COMPANIES = j.companies || [];
  if (!Q_COMPANY && COMPANIES[0]) Q_COMPANY = COMPANIES[0].id;
  renderCompanyPicker();
  renderCompanies();
}

// ── 업체 설정
const CF = [
  ["code", "구분 기호 (A, B, C…)"],
  ["name", "상호"],
  ["reg_no", "사업자번호"],
  ["ceo", "대표자"],
  ["address", "주소"],
  ["tel", "전화"],
  ["fax", "팩스"],
  ["bank", "은행"],
  ["account", "계좌번호"],
  ["holder", "예금주"],
];
function companyCard(c) {
  const r = c.rules || {};
  const i = c.id || "new";
  const f = (k, label) => `<div class="field"><label for="c${i}-${k}">${label}</label><input id="c${i}-${k}" class="input" value="${esc(c[k])}"></div>`;
  const n = (k, label, ph) => `<div class="field"><label for="c${i}-r-${k}">${label}</label><input id="c${i}-r-${k}" class="input num" type="number" min="0" value="${esc(r[k] ?? "")}" placeholder="${ph}"></div>`;
  return `<form class="panel" data-company="${i}">
    <div class="panel-head"><h2>${esc(c.code || "새 업체")} · ${esc(c.name || "")}</h2>
      <select class="select" id="c${i}-layout" style="width:auto"><option value="standard" ${c.layout === "standard" ? "selected" : ""}>기본 양식(인브리프)</option><option value="simple" ${c.layout !== "standard" ? "selected" : ""}>간단 양식</option></select></div>
    <div class="panel-body grid">
      <div class="grid three">${CF.map(([k, l]) => f(k, l)).join("")}</div>
      <p class="section-title" style="margin:8px 0 0">기본 단가·규칙</p>
      <div class="grid three">${COLOR().map(
        (p) => `<div class="field"><label for="c${i}-price-${p.id}">${shortName(p).replace("안전사고예방 ", "")} 단가</label><input id="c${i}-price-${p.id}" class="input num" type="number" min="0" value="${esc(r.prices?.[p.id] ?? "")}" placeholder="${p.price}"></div>`,
      ).join("")}</div>
      <div class="grid three">${COLOR().map(
        (p) => `<div class="field"><label for="c${i}-pages-${p.id}">${shortName(p).replace("안전사고예방 ", "")} 페이지</label><input id="c${i}-pages-${p.id}" class="input num" type="number" min="0" value="${esc(r.pages?.[p.id] ?? "")}"></div>`,
      ).join("")}</div>
      <div class="grid three">${n("shipPerBox", "박스당 택배비", "7000")}${n("freeShipMinQty", "이 권수부터 택배 무료 (0=없음)", "201")}${n("vatRate", "부가세(%)", "0")}</div>
      <div class="grid three">${n("roundDownTo", "총액 절사 단위(원)", "0")}</div>
      <div class="alert alert-err" hidden></div>
      <div><button class="btn btn-primary">저장</button></div>
    </div></form>`;
}
function renderCompanies() {
  const list = $("#company-list");
  if (list) list.innerHTML = COMPANIES.map(companyCard).join("");
}
$("#edit-companies").addEventListener("click", () => {
  openSheet("견적서 만들기", "청구 업체 정보",
    `<p class="hint" style="margin:0 0 16px">거래마다 실제로 판매·청구하는 업체 한 곳을 고르면 그 업체 양식과 가격으로 견적서가 나옵니다. 사업자 정보는 여기서 직접 등록해 주세요.</p><div class="grid" id="company-list"></div><div style="margin-top:16px"><button type="button" class="btn" id="add-company">+ 업체 추가</button></div>`);
  renderCompanies();
});
$("#sheet-body").addEventListener("click", (e) => {
  if (!e.target.closest("#add-company")) return;
  if (document.querySelector('[data-company="new"]')) return;
  $("#company-list").insertAdjacentHTML("beforeend", companyCard({ code: String.fromCharCode(65 + COMPANIES.length), layout: "simple", rules: {} }));
});
$("#sheet-body").addEventListener("submit", async (e) => {
  const form = e.target;
  if (!form.matches("[data-company]")) return;
  e.preventDefault();
  const i = form.dataset.company;
  const g = (k) => $(`#c${i}-${k}`).value;
  const company = Object.fromEntries(CF.map(([k]) => [k, g(k)]));
  company.layout = g("layout");
  company.rules = {
    prices: Object.fromEntries(PRODUCTS.map((p) => [p.id, g(`price-${p.id}`)])),
    pages: Object.fromEntries(PRODUCTS.map((p) => [p.id, g(`pages-${p.id}`)])),
  };
  for (const k of ["shipPerBox", "freeShipMinQty", "vatRate", "roundDownTo"]) company.rules[k] = g(`r-${k}`);
  const r = await api({ action: "saveCompany", id: i === "new" ? 0 : Number(i), company });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return showErr(form.querySelector(".alert"), j.message || "저장하지 못했습니다.");
  await loadCompanies();
});

// ───────────────── 거래 목록 ─────────────────
const COLS = [
  ["quote", "견적"],
  ["confirm", "확정"],
  ["docs", "계산서 필요 서류"],
  ["ship", "발송"],
  ["doc_invoice", "계산서"],
  ["paid", "입금"],
  ["done", "완료"],
];
const DOCS = [
  ["doc_regno", "고유번호증"],
  ["doc_statement", "거래명세표"],
  ["doc_invoice", "계산서"],
  ["doc_cert", "이수증"],
];
let DEALS = [];
// 묶음 접기는 사용자가 고른 것만 기억한다 (기본은 펼침)
const COLLAPSED = new Set(JSON.parse(localStorage.getItem("collapsedOrgs") || "[]"));
let TAB = "open";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// 올해 건은 12/10, 지난해 건은 25.8/11 처럼 연도를 붙인다
const ymd = (iso) => {
  const d = new Date(iso);
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${String(d.getFullYear()).slice(2)}.${md}`;
};
const fullDate = (iso) =>
  new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

function stepState(d, key) {
  if (key === "paid" && !d.steps.paid && d.paid_amount > 0) return "mixed";
  return d.steps[key] ? "true" : "false";
}
const isDone = (d) => Boolean(d.steps.done);
// 확정 금액(계약 금액)이 있으면 그것, 없으면 견적 금액
const amt = (d) => (d.contract_amount ?? d.total) || 0;
const man = (n) => (n >= 10000 ? `${Math.round(n / 1000) / 10}만` : won(n));
const TYPES = { pre: "선구매", post: "후불", split: "분할" };
const unpaid = (d) => !d.steps.done && !d.steps.paid && (d.steps.confirm || d.steps.ship);
// 권수 표시: 컬러 1·2·3권, 흑백이 있으면 뒤에 '흑백 1·2·3'
const qtyText = (d) => {
  const c = ["v1", "v2", "v3"].map((k) => d.qty?.[k] || 0).join("·");
  const b = ["b1", "b2", "b3"].map((k) => d.qty?.[k] || 0);
  return b.some(Boolean) ? `${c} <small class="bw">흑백 ${b.join("·")}</small>` : c;
};
const qtyPlain = (d) => qtyText(d).replace(/<[^>]+>/g, "");
const qtySum = (d) => ["v1", "v2", "v3", "b1", "b2", "b3"].reduce((s, k) => s + (d.qty?.[k] || 0), 0);
// 견적만 보내고 7일 넘게 확정이 안 된 거래 = 다시 연락할 곳. 두 달이 넘은 건은 지난 건으로 보고 띄우지 않는다.
const STALE_DAYS = 7, STALE_MAX = 60;
const staleDays = (d) => {
  if (d.ignored_at || !d.steps.quote || d.steps.confirm || d.steps.done) return 0;
  const days = Math.floor((Date.now() - new Date(d.steps.quote.at)) / 864e5);
  return days >= STALE_DAYS && days <= STALE_MAX ? days : 0;
};
// 목록용 메모 요약: 시트 원문의 날짜·담당자·연락처·종류처럼 다른 칸에 이미 있는 항목은 빼고 남은 내용만
const MEMO_HIDE = /^(날짜|소속|담당자|담당자 이름 및 직책|담당자연락처|연락처|전화|이메일|메일|종류|수량|필요 권수|권수)$/;
function memoSummary(memo) {
  return String(memo || "")
    .split(/\n| · /)
    .map((x) => x.trim())
    .filter((seg) => {
      const m = /^([^:]{1,20}):\s*(.*)$/.exec(seg);
      return seg && !(m && (MEMO_HIDE.test(m[1].trim()) || !m[2].trim()));
    })
    .join(" · ");
}
// 같은 기관 알아보기: 띄어쓰기·괄호(지역명 등)·(사)/사단법인·'시지회/지회' 차이는 무시
const orgKey = (n) =>
  String(n || "")
    .replace(/\(사\)|사단법인/g, "")
    .replace(/[(（][^)）]*[)）]/g, "")
    .replace(/\s+/g, "")
    .replace(/시지회/g, "지회");
const digits = (p) => String(p || "").replace(/\D/g, "");
// 합치기 후보 이유 (아니면 '')
function sameOrgWhy(a, b) {
  if (a.org_id === b.org_id) return "같은 기관";
  if (orgKey(a.org_name) && orgKey(a.org_name) === orgKey(b.org_name)) return "비슷한 기관명";
  if (a.email && b.email && a.email.trim().toLowerCase() === b.email.trim().toLowerCase()) return "같은 이메일";
  if (digits(a.phone).length >= 9 && digits(a.phone) === digits(b.phone)) return "같은 전화번호";
  return "";
}
const telHref = (p) => `tel:${String(p).replace(/[^\d+]/g, "")}`;

// 별표한 거래가 맨 위, 그 안에서는 최근 접수 순
// 정렬: 별표 → 기한이 빠른 순(기한 없는 건은 아래) → 최근 접수 순
const byStar = (a, b) =>
  Boolean(b.starred_at) - Boolean(a.starred_at) ||
  (a.todo_due || "9999") .localeCompare(b.todo_due || "9999") ||
  new Date(b.created_at) - new Date(a.created_at);
// 날짜 도우미 (한국 시간 기준 'YYYY-MM-DD')
const kstYmd = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(d);
const mdOf = (ymd) => (ymd ? `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}` : "");
const dueCls = (ymd) => (!ymd ? "" : ymd < kstYmd() ? "late" : ymd === kstYmd() ? "today" : "");
function filtered() {
  const term = $("#search").value.trim();
  return DEALS.filter((d) => {
    if (TAB === "ignored") { if (!d.ignored_at) return false; }
    else if (d.ignored_at && TAB !== "all") return false;
    if (TAB === "open" && isDone(d)) return false;
    if (TAB === "unpaid" && !unpaid(d)) return false;
    if (TAB === "done" && !isDone(d)) return false;
    if (TAB === "stale" && !staleDays(d)) return false;
    if (term && !`${d.org_name} ${d.contact_name}`.includes(term)) return false;
    return true;
  }).sort(byStar);
}

function renderDeals() {
  const counts = { open: 0, unpaid: 0, stale: 0, done: 0, all: DEALS.length, ignored: 0 };
  const unshipped = { v1: 0, v2: 0, v3: 0, b1: 0, b2: 0, b3: 0 };
  for (const d of DEALS) {
    if (d.ignored_at) { counts.ignored++; continue; }
    if (isDone(d)) counts.done++;
    else counts.open++;
    if (staleDays(d)) counts.stale++;
    if (unpaid(d)) counts.unpaid++;
    if (!d.steps.done && d.steps.confirm && !d.steps.ship) for (const k in unshipped) unshipped[k] += d.qty?.[k] || 0;
  }
  document.querySelectorAll("#tabs button").forEach((b) => {
    b.setAttribute("aria-pressed", b.dataset.tab === TAB);
    b.querySelector(".count").textContent = counts[b.dataset.tab];
  });
  $("#kpis").innerHTML = `
    <div class="kpi"><div class="label">진행 중</div><div class="value">${won(counts.open)}<small>건</small></div></div>
    <div class="kpi"><div class="label">확정됐지만 아직 안 보낸 책 <span class="hint">합계 ${won(Object.values(unshipped).reduce((a, b) => a + b, 0))}권</span></div>
      <div class="kpi-books"><b></b><span>1권</span><span>2권</span><span>3권</span>
        ${[["컬러", "v"], ["흑백", "b"]].map(([l, p]) => `<b>${l}</b>${[1, 2, 3].map((i) => `<div class="value">${won(unshipped[p + i])}<small>권</small></div>`).join("")}`).join("")}</div></div>`;
  const rows = filtered();
  $("#deals-empty").hidden = rows.length > 0;
  // 같은 기관은 묶는다. 2건 이상이면 맨 위에 묶음 줄(합계 권수·금액·진행 현황)을 두고, 건별 거래는 └ 줄로 늘 펼쳐 보인다(접기는 사용자가 고를 때만).
  const groups = new Map();
  for (const d of rows) {
    const k = orgKey(d.org_name);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  }
  $("#deal-rows").innerHTML = [...groups.entries()]
    .map(([k, list]) => {
      const byDate = (x, y) => new Date(x.created_at) - new Date(y.created_at);
      // 묶음 = 이번 진행 건만: 완료 안 된 거래 + 그 거래들과 접수일 90일 이내인 완료 거래. 무시한 거래는 뺀다.
      const all = DEALS.filter((d) => !d.ignored_at && orgKey(d.org_name) === k);
      const cur = currentOf(all);
      const past = all.filter((d) => !cur.includes(d)).sort(byDate);
      const tabCur = list.filter((d) => cur.includes(d)).sort(byDate);
      // 이 탭에 이번 진행 건이 없으면(완료·무시 탭의 옛 거래 등) 묶지 않고 그대로
      if (!tabCur.length) return list.map((d) => dealRow(d, 0, unmergedOthers([d]))).join("");
      const pastOpen = PAST_OPEN.has(k);
      const pastRows = pastOpen ? past.map((d) => dealRow(d, -1, "", true)).join("") : "";
      const link = pastLink(k, past, pastOpen);
      if (cur.length < 2) return dealRow(tabCur[0], 0, unmergedOthers(tabCur) + link) + pastRows;
      const open = !COLLAPSED.has(k);
      return groupRow(k, tabCur, open, cur, link) + (open ? tabCur.map((d) => dealRow(d, -1)).join("") : "") + pastRows;
    })
    .join("");
}

// ── 묶음 줄: 같은 기관 거래 여러 건의 합계
const GROUP_DAYS = 90;
// 이번 진행 건: 완료 안 된 거래 전부 + 그 거래와 접수일 90일 이내인 완료 거래. 진행 중인 거래가 하나도 없으면 가장 최근 거래 기준.
function currentOf(all) {
  if (!all.length) return [];
  let anchors = all.filter((d) => !isDone(d));
  if (!anchors.length) anchors = [all.reduce((a, b) => (new Date(b.created_at) > new Date(a.created_at) ? b : a))];
  const near = (d) => anchors.some((x) => Math.abs(new Date(d.created_at) - new Date(x.created_at)) <= GROUP_DAYS * 864e5);
  return all.filter((d) => !isDone(d) || anchors.includes(d) || near(d));
}
// 합계에서 뺀 옛 완료 거래: '지난 거래 N건' 링크, 누르면 회색 줄로 펼침
const PAST_OPEN = new Set();
function pastLink(k, past, open) {
  if (!past.length) return "";
  const t = past.map((d) => `${ymd(d.created_at)} ${qtyPlain(d)} · ${won(amt(d))}원`).join("\n");
  return `<button type="button" class="past-toggle" data-org="${esc(k)}" aria-expanded="${open}" title="${esc(`합계에 넣지 않은 지난 거래(완료, 90일 넘게 떨어짐):\n${t}`)}">${open ? "▾" : "▸"} 지난 거래 ${past.length}건</button>`;
}
const QTY_KEYS = ["v1", "v2", "v3", "b1", "b2", "b3"];
const sumQty = (list) => ({ qty: Object.fromEntries(QTY_KEYS.map((k) => [k, list.reduce((s, d) => s + (d.qty?.[k] || 0), 0)])) });
// 지금 어느 단계까지 왔나: '입금' > '발송' > '확정' > '견적' (완료면 '완료')
function stageText(d) {
  if (d.steps.done) return "완료";
  const last = [["paid", "입금"], ["ship", "발송"], ["confirm", "확정"], ["quote", "견적"]].find(([k]) => d.steps[k]);
  const base = last ? last[1] : d.paid_amount > 0 ? "일부 입금" : "단계 없음";
  const inv = d.steps.doc_invoice ? `계산서 ${mdOf(kstYmd(new Date(d.steps.doc_invoice.at)))} 발행` : d.invoices?.length ? `계산서 ${d.invoices.filter((i) => i.issued_at).length}/${d.invoices.length}` : d.invoice_date ? `계산서 ${mdOf(d.invoice_date)} 예정` : "";
  return [base, inv].filter(Boolean).join(" · ");
}
function groupRow(k, kids, open, all, link = "") {
  const live = all.length ? all : kids.filter((d) => !d.ignored_at);
  const hidden = live.filter((d) => !kids.includes(d)).length;
  const total = live.reduce((s, d) => s + amt(d), 0);
  const steps = [["confirm", "확정"], ["ship", "발송"], ["doc_invoice", "계산서"], ["paid", "입금"], ["done", "완료"]]
    .map(([s, l]) => `${l} ${live.filter((d) => d.steps[s]).length}/${live.length}`).join(" · ");
  const names = [...new Set(kids.map((d) => d.org_name))];
  const badges = open ? looseBadge(kids) : unmergedOthers(kids);
  const lines = open ? "" : `<div class="grp-lines">${kids.map((d) => `<div>└ ${ymd(d.created_at)} <b>${qtyPlain(d)}</b> ${won(amt(d))} · ${esc(stageText(d))}</div>`).join("")}</div>`;
  const dates = [ymd(kids[0].created_at), ymd(kids[kids.length - 1].created_at)];
  return `<tr class="group-head" data-org="${esc(k)}">
      <td class="c"></td>
      <td>${dates[0] === dates[1] ? dates[0] : `${dates[0]}~<br>${dates[1]}`}</td>
      <td><span class="org-name">${esc(names[0])}</span>${names.length > 1 ? `<span class="note-badge">외 이름 ${names.length - 1}</span>` : ""}<span class="src grp-count">${live.length}건 묶음</span>${badges}${link}<button type="button" class="grp" data-org="${esc(k)}" aria-expanded="${open}">${open ? "▾ 접기" : "▸ 펼치기"}</button>${lines}</td>
      <td class="contact muted">합계</td>
      <td class="num"><b>${qtyText(sumQty(live))}</b></td>
      <td class="num"><b>${won(total)}</b><small class="muted"> (${live.length}건)</small>${hidden ? `<div class="muted grp-hidden" title="다른 탭(완료 등)에 있는 거래도 합계에 들어 있습니다">이 탭 밖 ${hidden}건 포함</div>` : ""}</td>
      <td colspan="${COLS.length + 3}" class="grp-steps">${steps}</td></tr>`;
}
// 미반영 견적: 이 거래에 '이력만'으로 합친 견적 + 아직 합치지 않은 같은 기관 문의(이 묶음 밖)
const qtyBrief = (q) => QTY_KEYS.filter((k) => q?.[k]).map((k) => `${k[0] === "b" ? "흑백 " : ""}${k[1]}권 ${won(q[k])}`).join(", ") || "0권";
const isSum = (m) => m.merge_mode === "sum";
const unmergedOthers = (list) => histBadge(list) + looseBadge(list);
function histBadge(list) {
  const hist = list.flatMap((d) => (d.merged || []).filter((m) => !isSum(m)).map((m) => ({ ...m, parent: d.id })));
  if (!hist.length) return "";
  {
    const t = hist.map((m) => `${ymd(m.created_at)} ${qtyBrief(m.qty)} · ${won(m.contract_amount ?? m.total)}원${m.quote_no ? ` (${m.quote_no})` : ""}`).join("\n");
    const one = hist.length === 1 ? ` (${qtyBrief(hist[0].qty)}·${won(hist[0].contract_amount ?? hist[0].total)})` : "";
    return `<button type="button" class="src warn hist-open" data-deal="${hist[0].parent}" title="${esc(`권수에 안 들어간 견적 이력:\n${t}\n누르면 견적 이력에서 '권수 합산'으로 바꿀 수 있습니다`)}">미반영 견적 ${hist.length}건${one}</button>`;
  }
}
function looseBadge(list) {
  const ids = new Set(list.map((d) => d.id));
  const keys = new Set(list.map((d) => orgKey(d.org_name)));
  // 같은 이름(묶음)은 이미 합계에 들어 있으니, 이름은 다르지만 같은 이메일·전화 등으로 보이는 문의만
  const loose = DEALS.filter((x) => !ids.has(x.id) && !keys.has(orgKey(x.org_name)) && !x.ignored_at && !isDone(x) && list.some((d) => !d.ignored_at && sameOrgWhy(d, x)));
  if (!loose.length) return "";
  {
    const t = loose.map((x) => `${ymd(x.created_at)} ${x.org_name} ${qtyPlain(x)} · ${won(amt(x))}원`).join("\n");
    return `<button type="button" class="src warn hist-open" data-deal="${list[0].id}" title="${esc(`아직 합치지 않은 같은 기관 문의:\n${t}`)}">합칠 문의 ${loose.length}건</button>`;
  }
}

// more: 0 = 혼자인 거래, -1 = 묶음 안 └ 줄. extra = 혼자인 거래에 붙일 배지
function dealRow(d, more = 0, extra = "", past = false) {
  const stale = staleDays(d);
  const zero = !d.total && qtySum(d) > 0;
  const fresh = isFresh(d);
  const cls = [d.ignored_at && "ignored", d.starred_at && "starred", fresh && "fresh", more < 0 && "child", past && "past"].filter(Boolean).join(" ");
  return `<tr data-id="${d.id}" class="${cls}">
      <td class="c">${more < 0 ? "" : `<button type="button" class="row-star" data-star="${d.starred_at ? 0 : 1}" aria-pressed="${Boolean(d.starred_at)}" title="${d.starred_at ? `관심 기관 해제 (${esc(d.starred_by || "")} 표시)` : "관심 기관으로 맨 위에 올리기"}" aria-label="별표">${d.starred_at ? "★" : "☆"}</button>`}</td>
      <td>${ymd(d.created_at)}</td>
      <td>${more < 0 ? '<span class="child-mark">└</span>' : ""}<span class="org-name">${esc(d.org_name)}</span>${fresh ? '<span class="src new">NEW</span>' : ""}${d.source === "chatbot" || d.source === "sheet" ? '<span class="src">챗봇</span>' : ""}${d.company_code && d.company_code !== "A" ? `<span class="src">${esc(d.company_code)}</span>` : ""}${TYPES[d.deal_type] ? `<span class="src type">${TYPES[d.deal_type]}</span>` : ""}${d.merged?.filter(isSum).length ? `<span class="note-badge" title="권수에 합산한 견적">합산 ${d.merged.filter(isSum).length}</span>` : ""}${d.production ? `<span class="src prod">제작 · ${d.steps.print ? "인쇄 완료" : "인쇄 전"}</span>` : ""}${stale ? `<span class="src warn" title="견적 보낸 뒤 확정 소식이 없습니다">견적 ${stale}일째</span>` : ""}${zero ? '<span class="src warn">금액 확인</span>' : ""}${d.note_count ? `<span class="note-badge">메모 ${d.note_count}</span>` : ""}${d.file_count ? `<span class="note-badge">파일 ${d.file_count}</span>` : ""}${more < 0 ? histBadge([d]) : extra}</td>
      <td class="contact">${esc(d.contact_name)}${d.phone ? `<a href="${telHref(d.phone)}" class="tel">${esc(d.phone)}</a>` : ""}</td>
      <td class="num">${qtyText(d)}</td>
      <td class="num">${d.contract_amount != null && d.contract_amount !== d.total ? `<span class="amt-fixed" title="확정 금액 (견적 ${won(d.total)}원)">${won(d.contract_amount)}<small>확정</small></span>` : won(d.total)}</td>
      ${COLS.map(([k, label]) => {
        if (k === "doc_invoice") return `<td class="c">${invoiceCell(d)}</td>`;
        if (k === "docs") return `<td class="c">${docsCell(d)}</td>`;
        if (k === "paid" && !d.steps.paid && d.paid_amount > 0) return `<td class="c">${payCell(d)}</td>`;
        const st = stepState(d, k);
        const title = d.steps[k] ? `${fullDate(d.steps[k].at)} ${d.steps[k].by}` : label;
        return `<td class="c"><button class="tick" role="checkbox" aria-checked="${st}" data-step="${k}" title="${esc(title)}" aria-label="${label}">${st === "true" ? "✓" : st === "mixed" ? "–" : ""}</button></td>`;
      }).join("")}
      ${memoCell(d)}
      <td class="c">${ballCell(d)}</td>
      <td class="c"><button type="button" class="row-x" data-ignore="${d.ignored_at ? 0 : 1}" title="${d.ignored_at ? `되돌리기 (${esc(d.ignored_by || "")} 무시함)` : "무시 (취소선)"}" aria-label="${d.ignored_at ? "되돌리기" : "무시"}">${d.ignored_at ? "↺" : "✕"}</button></td></tr>`;
}

// 서류 칸: 고유번호증(파일 이름에 '고유번호·사업자'가 있거나 직접 체크) / 배송지 / 계산서 이메일. 셋 다 있으면 초록.
function docsOf(d) {
  return [
    ["증", Boolean(d.has_regno_file || d.steps.doc_regno), "고유번호증(사업자등록증): 파일을 올리거나 거래 창 진행 단계에서 체크"],
    ["주소", Boolean(d.org_address), "배송 주소: 거래 창에서 입력"],
    ["메일", Boolean(d.org_invoice_email), "계산서 이메일: 거래 창에서 입력"],
  ];
}
// 메모·기한 칸: 메모 첫 줄(옛 '다음 할 일'이 남아 있으면 그것 먼저) + 기한
function memoCell(d) {
  const text = [d.todo, memoSummary(d.memo)].filter(Boolean).join(" · ");
  const due = d.todo_due ? `<span class="due">${mdOf(d.todo_due)}${text ? "" : " 기한"}</span>` : "";
  return `<td class="todo ${d.steps.done ? "" : dueCls(d.todo_due)}" title="${esc(text)}">${text || due ? `${due}${esc(text)}` : '<span class="muted">—</span>'}</td>`;
}
function docsCell(d) {
  const list = docsOf(d);
  const all = list.every(([, ok]) => ok);
  return `<span class="docs ${all ? "all" : ""}">${list.map(([n, ok, t]) => `<i class="${ok ? "ok" : ""}" title="${esc(t)}">${ok ? "✓" : ""}${n}</i>`).join("")}</span>`;
}
// 공: 지금 누가 움직여야 하나. 누를 때마다 없음 → 우리 → 기관 → 없음
const ballDays = (d) => (d.ball_at ? Math.floor((Date.now() - new Date(d.ball_at)) / 864e5) : 0);
function ballCell(d) {
  if (d.ball === "us") return `<button type="button" class="ball us" data-ball="them" title="우리가 할 차례. 누르면 '기관'으로">우리</button>`;
  if (d.ball === "them") {
    const n = ballDays(d);
    return `<button type="button" class="ball them ${n >= 7 ? "long" : ""}" data-ball="" title="기관 회신 대기. 누르면 비움">기관${n ? ` ${n}일째` : ""}</button>`;
  }
  return `<button type="button" class="ball none" data-ball="us" title="누르면 '우리'로">–</button>`;
}
const setBall = (id, value) =>
  optimistic(id, (d) => { d.ball = value; d.ball_at = value ? new Date().toISOString() : null; }, { action: "ball", id, value });

// 입금 칸(일부만 들어온 경우): '60만 / 210만'. 누르면 거래 창의 입금 내역으로
function payCell(d) {
  const n = d.payments?.length || 0;
  return `<button type="button" class="pay part" data-money="1" title="${esc(`입금 ${n}회 · ${won(d.paid_amount)} / ${won(amt(d))}원. 누르면 입금 내역`)}">${man(d.paid_amount)}<small>/${man(amt(d))}</small></button>`;
}
// 계산서 칸: 미정 → '12/11 예정' → 발행 체크 시 '✓ 12/11'. 나눠 발행하면 '1/2 · 12/20'
function invoiceCell(d) {
  const s = d.steps.doc_invoice;
  const inv = d.invoices || [];
  if (inv.length && !s) {
    const done = inv.filter((i) => i.issued_at).length;
    const next = inv.find((i) => !i.issued_at && i.plan_date);
    return `<button type="button" class="inv split ${next ? dueCls(next.plan_date) : ""}" data-money="1" title="계산서 ${inv.length}번에 나눠 발행 중. 누르면 발행 내역">${done}/${inv.length}${next ? ` · ${mdOf(next.plan_date)}` : ""}</button>`;
  }
  if (s) return `<button type="button" class="inv issued" data-step="doc_invoice" title="${esc(`${fullDate(s.at)} ${s.by} 발행 체크`)}">✓ ${mdOf(kstYmd(new Date(s.at)))}</button>`;
  if (d.invoice_date) return `<button type="button" class="inv ${dueCls(d.invoice_date)}" data-step="doc_invoice" title="발행 예정일. 누르면 발행 체크">${mdOf(d.invoice_date)} 예정</button>`;
  return `<button type="button" class="inv none" data-step="doc_invoice" title="발행 예정일은 거래 창에서 적습니다. 누르면 발행 체크">미정</button>`;
}

// 체크·무시 직후 잠깐 '되돌리기'를 띄운다
let toastTimer;
function toast(text, undo) {
  const t = $("#toast");
  t.onclick = null;
  t.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button" class="link">되돌리기</button>' : ""}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 6000);
  if (undo) t.querySelector("button").onclick = () => { t.hidden = true; undo(); };
}


// 들어온 지 하루가 안 된 거래는 색을 달리한다
const isFresh = (d) => !d.ignored_at && Date.now() - new Date(d.created_at) < 864e5;

// 새 견적 문의 알림: 이 브라우저에서 마지막으로 확인한 때 이후 챗봇으로 새로 들어온 문의만 센다.
// 합쳐졌거나 무시한 거래는 빼고, 한 번 띄우면 확인한 것으로 친다. 기관 이름을 누르면 그 거래 창이 열린다.
const SEEN_KEY = "wb-seen-at";
function notifyNew() {
  const latest = DEALS.reduce((m, d) => (d.created_at > m ? d.created_at : m), "");
  const seen = localStorage.getItem(SEEN_KEY);
  if (!seen) return latest && localStorage.setItem(SEEN_KEY, latest);
  const fresh = DEALS.filter((d) => d.source === "chatbot" && !d.ignored_at && d.created_at > seen);
  if (latest > seen) localStorage.setItem(SEEN_KEY, latest);
  if (!fresh.length) return;
  const t = $("#toast");
  t.innerHTML = `<span>새 견적 문의 ${fresh.length}건:</span>${fresh.map((d) => `<button type="button" class="link" data-open="${d.id}">${esc(d.org_name)}</button>`).join("")}<button type="button" class="link toast-x" aria-label="닫기">✕</button>`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 20000);
  t.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    t.hidden = true;
    const d = DEALS.find((x) => x.id === Number(b.dataset.open));
    if (d) openDeal(d);
  };
}
async function loadDeals(quiet) {
  const r = await api({ action: "list" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return quiet ? undefined : renderDeals();
  // 합쳐진 거래는 대표 거래의 '견적 이력'으로만 보인다
  DEALS = j.deals.filter((d) => !d.merged_into);
  notifyNew();
  // 견적서 화면 기관명 칸에서 고를 수 있게 (같은 이름이면 그 기관 거래에 연결되고 '견적'이 체크된다)
  const dl = $("#org-list");
  if (dl) dl.innerHTML = [...new Set(DEALS.filter((d) => !d.ignored_at).map((d) => d.org_name))].map((n) => `<option value="${esc(n)}">`).join("");
  renderDeals();
}
function replaceDeal(d) {
  const i = DEALS.findIndex((x) => x.id === d.id);
  if (i >= 0) DEALS[i] = d;
  else DEALS.unshift(d);
  renderDeals();
}
// 누르는 즉시 화면에 반영하고(서버는 서울, DB는 싱가포르라 응답까지 0.2초 남짓 걸린다) 저장은 뒤에서 한다.
// 저장이 실패하면 원래대로 되돌리고 알린다.
let INFLIGHT = 0;
async function optimistic(id, change, body) {
  INFLIGHT++;
  try { return await optimisticRun(id, change, body); } finally { INFLIGHT--; }
}
// 1분마다, 그리고 다른 창에 있다가 돌아올 때 목록을 새로 받아 온다 (저장 중인 체크가 있으면 다음 차례로 미룬다)
setInterval(() => { if (!document.hidden && !INFLIGHT && !$("#app").hidden) loadDeals(true); }, 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && !INFLIGHT && !$("#app").hidden && DEALS.length) loadDeals(true); });
async function optimisticRun(id, change, body) {
  const before = DEALS.find((x) => x.id === id);
  if (!before) return;
  const local = { ...before, steps: { ...before.steps } };
  change(local);
  replaceDeal(local);
  try {
    const r = await api(body);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.deal) throw new Error(j.message);
    // 그사이 다른 칸을 또 눌렀을 수 있으니, 이 요청이 바꾼 값만 서버 값으로 맞춘다
    applyFrom(id, j.deal, body);
    return j.deal;
  } catch (e) {
    applyFrom(id, before, body, true);
    toast("저장하지 못해 되돌렸습니다. 잠시 후 다시 눌러 주세요.");
  }
}
function applyFrom(id, src, body, revert) {
  const cur = DEALS.find((x) => x.id === id);
  if (!cur) return;
  const next = { ...cur, ...pickServer(src, body), steps: { ...cur.steps } };
  const keys = !body.step ? [] : body.value ? [body.step, "paid", "doc_invoice", "done"] : [body.step];
  for (const k of keys) {
    if (!revert && k !== body.step && cur.steps[k] && !src.steps[k]) continue; // 자동 칸은 서버가 새로 채운 것만 받아 온다
    if (src.steps[k]) next.steps[k] = src.steps[k];
    else delete next.steps[k];
  }
  replaceDeal(next);
}
const pickServer = (d, body) =>
  body.action === "ball" ? { ball: d.ball, ball_at: d.ball_at } : body.action === "star" ? { starred_at: d.starred_at, starred_by: d.starred_by } : body.action === "ignore" ? { ignored_at: d.ignored_at, ignored_by: d.ignored_by } : {};
const mark = () => ({ at: new Date().toISOString(), by: $("#me").textContent || "" });
function check(id, step, value) {
  return optimistic(
    id,
    (d) => {
      if (value) {
        d.steps[step] = mark();
        // 발송·계산서·입금이 다 끝나면 '완료'도 자동으로
        if (step !== "done" && !d.steps.done && d.steps.ship && d.steps.doc_invoice && d.steps.paid) d.steps.done = { at: new Date().toISOString(), by: "자동" };
      } else delete d.steps[step];
    },
    { action: "check", id, step, value },
  );
}
const setStar = (id, value) =>
  optimistic(id, (d) => { d.starred_at = value ? new Date().toISOString() : null; d.starred_by = value ? $("#me").textContent : null; }, { action: "star", id, value });
const setIgnore = (id, value) =>
  optimistic(id, (d) => { d.ignored_at = value ? new Date().toISOString() : null; d.ignored_by = value ? $("#me").textContent : null; }, { action: "ignore", id, value });

$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  TAB = b.dataset.tab;
  renderDeals();
});
$("#search").addEventListener("input", renderDeals);
$("#deal-rows").addEventListener("click", (e) => {
  const tr = e.target.closest("tr");
  if (!tr) return;
  const id = Number(tr.dataset.id);
  if (e.target.closest("a.tel")) return;
  const pastBtn = e.target.closest(".past-toggle");
  if (pastBtn) {
    e.stopPropagation();
    const org = pastBtn.dataset.org;
    PAST_OPEN.has(org) ? PAST_OPEN.delete(org) : PAST_OPEN.add(org);
    return renderDeals();
  }
  const grp = e.target.closest(".grp");
  if (grp) {
    e.stopPropagation();
    const org = grp.dataset.org;
    COLLAPSED.has(org) ? COLLAPSED.delete(org) : COLLAPSED.add(org);
    localStorage.setItem("collapsedOrgs", JSON.stringify([...COLLAPSED]));
    return renderDeals();
  }
  const hist = e.target.closest(".hist-open");
  if (hist) {
    e.stopPropagation();
    return openDeal(DEALS.find((x) => x.id === Number(hist.dataset.deal)), "history");
  }
  if (!tr.dataset.id) {
    // 묶음 줄을 누르면 접기/펼치기
    const org = tr.dataset.org;
    COLLAPSED.has(org) ? COLLAPSED.delete(org) : COLLAPSED.add(org);
    localStorage.setItem("collapsedOrgs", JSON.stringify([...COLLAPSED]));
    return renderDeals();
  }
  const ball = e.target.closest(".ball");
  if (ball) {
    e.stopPropagation();
    return setBall(id, ball.dataset.ball);
  }
  const star = e.target.closest(".row-star");
  if (star) {
    e.stopPropagation();
    return setStar(id, star.dataset.star === "1");
  }
  const x = e.target.closest(".row-x");
  if (x) {
    e.stopPropagation();
    const value = x.dataset.ignore === "1";
    toast(value ? "무시 목록으로 옮겼습니다" : "되돌렸습니다", () => setIgnore(id, !value));
    return setIgnore(id, value);
  }
  const money = e.target.closest("[data-money]");
  if (money) {
    e.stopPropagation();
    return openDeal(DEALS.find((x) => x.id === id), "money");
  }
  const tick = e.target.closest(".tick, .inv");
  if (tick) {
    e.stopPropagation();
    const d = DEALS.find((x) => x.id === id);
    const step = tick.dataset.step;
    const value = stepState(d, step) !== "true";
    const label = [...COLS, ...DOCS].find(([k]) => k === step)?.[1] || "";
    toast(`${d.org_name} · ${label} ${value ? "체크" : "체크 해제"}`, () => check(id, step, !value));
    return check(id, step, value);
  }
  openDeal(DEALS.find((x) => x.id === id));
});
$("#new-deal").addEventListener("click", () => openDeal(null));

// ───────────────── 오른쪽 상세 창 ─────────────────
function openSheet(kicker, title, html, foot = "", wide = false) {
  $("#sheet-kicker").textContent = kicker;
  $("#sheet-title").textContent = title;
  $("#sheet-body").innerHTML = html;
  $("#sheet-foot").innerHTML = foot;
  $("#sheet-foot").hidden = !foot;
  $("#sheet").classList.toggle("wide", wide);
  $("#sheet").hidden = $("#scrim").hidden = false;
}
function closeSheet() {
  $("#sheet").hidden = $("#scrim").hidden = true;
}
$("#sheet-close").addEventListener("click", closeSheet);
$("#scrim").addEventListener("click", closeSheet);
document.addEventListener("keydown", (e) => e.key === "Escape" && closeSheet());

function dealForm(d) {
  const v = (x) => esc(x ?? "");
  const p = (id) => (d?.prices?.[id] ?? "");
  return `
  <form id="deal-form" class="grid" novalidate>
    <div class="todo-box grid">
      <div class="grid two">
        <div class="field"><label for="f-todo-due">기한</label><input id="f-todo-due" class="input" type="date" value="${v(d?.todo_due)}"></div>
        <div class="field"><label for="f-inv-date">계산서 발행 예정일</label><input id="f-inv-date" class="input" type="date" value="${v(d?.invoice_date)}"></div>
      </div>
      <label class="check-line"><input type="checkbox" id="f-prod" ${d?.production ? "checked" : ""}> 제작 건 <span class="hint">(새로 인쇄하는 거래만 켜면 '인쇄' 단계가 생깁니다. 재고 출고는 끄세요)</span></label>
    </div>
    ${COMPANIES.length > 1 ? `<div class="field"><label for="f-company">청구 업체</label><select id="f-company" class="select">${COMPANIES.map((c) => `<option value="${c.id}" ${(d?.company_id || COMPANIES[0].id) === c.id ? "selected" : ""}>${esc(c.code)} · ${esc(c.name)}</option>`).join("")}</select></div>` : ""}
    ${d ? "" : `<div class="field suggest"><label for="f-org">기관명</label><input id="f-org" class="input" required autocomplete="off" placeholder="이름을 치면 예전 기관이 나옵니다"><ul id="org-suggest" hidden></ul></div>`}
    <div class="grid two">
      <div class="field"><label for="f-contact">담당자</label><input id="f-contact" class="input" value="${v(d?.contact_name)}"></div>
      <div class="field"><label for="f-phone">연락처</label><input id="f-phone" class="input" value="${v(d?.phone)}"></div>
    </div>
    <div class="field"><label for="f-email">이메일 <span class="hint">주소 여러 개·메모를 함께 적어도 됩니다</span></label><input id="f-email" class="input" inputmode="email" autocomplete="off" value="${v(d?.email)}"></div>
    <div class="field"><label>권수</label>${[["컬러", COLOR()], ["흑백", BW()]].map(([l, list]) => `<div class="qty-row"><span>${l}</span><div class="qty-grid">${list.map(
      (pr) => `<input id="f-qty-${pr.id}" class="input num" type="number" min="0" placeholder="${shortName(pr).replace("안전사고예방 ", "")}" value="${d?.qty?.[pr.id] || ""}" aria-label="${shortName(pr)} 권수">`,
    ).join("")}</div></div>`).join("")}</div>
    <details ${d && (Object.keys(d.prices || {}).length || Number(d.discount_rate) || d.shipping !== null) ? "open" : ""}>
      <summary class="hint" style="cursor:pointer">단가·할인·택배비 조정</summary>
      <div class="grid" style="margin-top:12px">
        ${[["컬러", COLOR()], ["흑백", BW()]].map(([l, list]) => `<div class="qty-row"><span>${l}</span><div class="qty-grid">${list.map((pr) => `<input id="f-price-${pr.id}" class="input num" type="number" min="0" placeholder="${pr.price}" value="${p(pr.id)}" aria-label="${shortName(pr)} 단가">`).join("")}</div></div>`).join("")}
        <div class="grid two">
          <div class="field"><label for="f-discount">할인율(%)</label><input id="f-discount" class="input num" type="number" min="0" max="100" step="0.1" value="${Number(d?.discount_rate) || 0}"></div>
          <div class="field"><label for="f-ship">택배비(원)</label><input id="f-ship" class="input num" type="number" min="0" placeholder="자동" value="${d?.shipping ?? ""}"></div>
        </div>
      </div>
    </details>
    <div class="grid two">
      <div class="field"><label for="f-due">도착 희망일</label><input id="f-due" class="input" value="${v(d?.due_date)}" placeholder="예: 12/24"></div>
      <div class="field"><label for="f-type">거래 유형</label><select id="f-type" class="select">${[["", "일반"], ...Object.entries(TYPES)].map(([k, l]) => `<option value="${k}" ${(d?.deal_type || "") === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    </div>
    <div class="field"><label for="f-contract">확정 금액(원) <span class="hint">계약·확정된 금액이 견적과 다를 때만. 비우면 견적 금액${d ? ` ${won(d.total)}원` : ""}</span></label><input id="f-contract" class="input num" type="number" min="0" value="${d?.contract_amount ?? ""}" placeholder="견적 금액 그대로"></div>
    <div class="grid two">
      <div class="field"><label for="f-addr">배송 주소</label><input id="f-addr" class="input" value="${v(d?.org_address)}"></div>
      <div class="field"><label for="f-inv">계산서 이메일</label><input id="f-inv" class="input" value="${v(d?.org_invoice_email)}"></div>
    </div>
  </form>`;
}
// 메모: 예전 '다음 할 일'에 적힌 글이 있으면 메모 맨 위로 옮겨 보여 준다 (저장하면 메모에 남음, 지우지 않음)
function memoField(d) {
  const todo = (d?.todo || "").trim();
  const memo = d?.memo || "";
  const val = todo && !memo.includes(todo) ? `할 일: ${todo}${memo ? "\n" + memo : ""}` : memo;
  return `<div class="field memo-field"><label for="f-memo">메모 <span class="hint">할 일·통화 내용·특이사항 모두 여기에</span></label><textarea id="f-memo" class="textarea" form="deal-form" placeholder="예: 12/15까지 고유번호증 받기 · 계산서는 1월에 발행 요청">${esc(val)}</textarea></div>`;
}
function dealActions(d) {
  return `<div id="f-err" class="alert alert-err" role="alert" hidden></div>
    <div class="row-actions"><button class="btn btn-primary" id="f-save" form="deal-form">${d ? "저장" : "등록"}</button><span id="f-saved" class="saved-note" role="status" aria-live="polite"></span>
      ${d ? `<button type="button" class="btn" id="f-pdf">견적서 PDF</button><button type="button" class="btn" id="f-label">택배 라벨 인쇄</button><button type="button" class="btn btn-danger" id="f-del" style="margin-left:auto">삭제</button>` : ""}</div>`;
}
function formValues() {
  const qty = {}, prices = {};
  for (const pr of PRODUCTS) {
    qty[pr.id] = Number($(`#f-qty-${pr.id}`).value) || 0;
    const v = $(`#f-price-${pr.id}`).value;
    if (v !== "") prices[pr.id] = Number(v);
  }
  return {
    contactName: $("#f-contact").value,
    phone: $("#f-phone").value,
    email: $("#f-email").value,
    qty,
    prices,
    discountRate: Number($("#f-discount").value) || 0,
    shipping: $("#f-ship").value === "" ? "" : Number($("#f-ship").value),
    dueDate: $("#f-due").value,
    contractAmount: $("#f-contract").value,
    dealType: $("#f-type").value,
    address: $("#f-addr").value,
    invoiceEmail: $("#f-inv").value,
    memo: $("#f-memo").value,
    todo: "",
    todoDue: $("#f-todo-due").value,
    invoiceDate: $("#f-inv-date").value,
    production: $("#f-prod").checked,
    companyId: $("#f-company") ? Number($("#f-company").value) : 0,
  };
}

function openDeal(d, focusDocs) {
  const tick = (k, label, extra = "") => {
    const s = d.steps[k];
    return `<label class="step"><button type="button" class="tick" role="checkbox" aria-checked="${s ? "true" : "false"}" data-step="${k}">${s ? "✓" : ""}</button><span>${label}<small title="${s ? esc(`${fullDate(s.at)} ${s.by}`) : ""}">${s ? `${ymd(s.at)} · ${esc(s.by)}` : extra || "&nbsp;"}</small></span></label>`;
  };
  const flow = d
    ? [...COLS.filter(([k]) => k !== "done" && k !== "docs").flatMap((c) => (c[0] === "ship" && d.production ? [["print", "인쇄"], c] : [c])), ...DOCS.filter(([k]) => k !== "doc_regno" && !COLS.some(([c]) => c === k)), ["done", "완료"]]
    : [];
  const need = (ok, label, field) => `<button type="button" class="need ${ok ? "ok" : ""}" data-focus="${field}"><b>${ok ? "✓" : "!"}</b><span>${label}<small>${ok ? "입력됨" : "비어 있음 · 눌러서 입력"}</small></span></button>`;
  const top = d
    ? `<div class="deal-top">
        <section><p class="section-title">진행 단계 <span class="hint">체크하면 날짜와 이름이 남습니다</span></p><div class="steps steps-row">${flow.map(([k, l]) => tick(k, l)).join("")}</div></section>
        <section class="need-box"><p class="section-title">계산서 필요 서류</p><div class="steps need-row">${tick("doc_regno", "고유번호증", d.has_regno_file ? "파일 있음" : "")}${need(Boolean(d.org_address), "배송 주소", "f-addr")}${need(Boolean(d.org_invoice_email), "계산서 이메일", "f-inv")}</div></section>
      </div>`
    : "";
  const right = d
    ? `${memoField(d)}
      <div id="money" class="card-box">${moneyHtml(d)}</div>
      ${historyHtml(d)}
      <div class="file-drop" id="file-drop"><p class="section-title">파일 <span class="hint">통장사본·계약서·받은 서류 등, 한 파일 3MB까지</span></p><ul class="files" id="files"><li class="hint">불러오는 중…</li></ul>
        <div class="file-drop-row"><label class="btn">파일 올리기<input type="file" id="file-input" multiple hidden></label><span class="hint">또는 여기로 파일을 끌어다 놓으세요</span><span class="hint" id="file-status"></span></div><div id="file-err" class="alert alert-err" hidden style="margin-top:8px"></div></div>
      <div><p class="section-title">기관 <button type="button" class="link" id="open-org">메모·지난 거래 보기${d.note_count ? ` (${d.note_count})` : ""}</button>${d.quote_no && /^(chatbot|sheet)$/.test(d.source) ? `<button type="button" class="link" id="open-chat" style="margin-left:12px">챗봇 대화 보기</button>` : ""}</p></div>`
    : memoField(null);
  openSheet(
    d ? `${{ chatbot: "챗봇 접수", sheet: "챗봇 접수(시트에서 가져옴)", sheet_demand: "수요 문의 시트에서 가져옴" }[d.source] || "직접 등록"} · ${fullDate(d.created_at)}${d.quote_no ? " · " + d.quote_no : ""}` : "새 기관 등록",
    d ? `${d.org_name}  ·  ${qtyPlain(d)}권 · ${won(amt(d))}원${TYPES[d.deal_type] ? ` · ${TYPES[d.deal_type]}` : ""}` : "새 거래",
    `${top}<div class="deal-cols"><div class="deal-col">${dealForm(d)}</div><div class="deal-col">${right}</div></div>`,
    dealActions(d),
    true,
  );
  document.querySelectorAll("#sheet-body .need").forEach((b) => b.addEventListener("click", () => $(`#${b.dataset.focus}`).focus()));

  if (d) {
    $("#sheet-body .deal-top").addEventListener("click", async (e) => {
      const t = e.target.closest(".tick");
      if (!t) return;
      // 창은 다시 그리지 않고 그 칸만 바로 바꾼다 (적고 있던 내용이 지워지지 않게)
      const value = t.getAttribute("aria-checked") !== "true";
      const paint = (v, m) => {
        t.setAttribute("aria-checked", v ? "true" : "false");
        t.textContent = v ? "✓" : "";
        t.nextElementSibling.querySelector("small").innerHTML = v && m ? `${fullDate(m.at)} · ${esc(m.by)}` : "&nbsp;";
      };
      paint(value, mark());
      const nd = await check(d.id, t.dataset.step, value);
      const cur = DEALS.find((x) => x.id === d.id);
      paint(Boolean(cur?.steps[t.dataset.step]), cur?.steps[t.dataset.step]);
      if (nd) Object.assign(d, cur);
    });
    $("#open-org").addEventListener("click", () => openOrg(d.org_id));
    $("#open-chat")?.addEventListener("click", () => showChatFor(d.quote_no));
    wireFiles(d);
    wireMoney(d);
    wireHistory(d);
    $("#f-label").addEventListener("click", () => {
      const addr = $("#f-addr").value.trim();
      if (!addr) {
        showErr($("#f-err"), "배송 주소를 먼저 적어 주세요. 적은 주소는 '저장'을 누르면 기관에 남아 다음에도 그대로 나옵니다.");
        return $("#f-addr").focus();
      }
      showErr($("#f-err"), "");
      printLabel({ org: d.org_name, address: addr, name: $("#f-contact").value.trim(), phone: $("#f-phone").value.trim() });
    });
    $("#f-pdf").addEventListener("click", (e) =>
      download({ action: "quotePdf", dealId: d.id, org: d.org_name, name: $("#f-contact").value, quoteNo: d.quote_no || `D-${d.id}`, ...formValues() }, $("#f-err"), e.currentTarget),
    );
    $("#f-del").addEventListener("click", async () => {
      if (!confirmDelete(d)) return;
      await api({ action: "deleteDeal", id: d.id });
      DEALS = DEALS.filter((x) => x.id !== d.id);
      renderDeals();
      closeSheet();
    });
    if (focusDocs === "money") $("#money").scrollIntoView();
    else if (focusDocs === "history") $("#history")?.scrollIntoView();
    else if (focusDocs) $("#sheet-body .steps").scrollIntoView();
  } else {
    wireOrgSuggest();
    $("#f-org").focus();
  }
  const memo = $("#f-memo");
  const grow = () => { memo.style.height = "auto"; memo.style.height = `${Math.max(200, memo.scrollHeight + 2)}px`; };
  memo.addEventListener("input", grow);
  grow();
  const form = $("#deal-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#f-err"), btn = $("#f-save");
    showErr(err, "");
    $("#f-saved").textContent = "";
    // 브라우저 자체 형식 검사는 끄고(novalidate) 여기서 검사한다: 문제 있는 칸을 빨갛게 표시하고 이름을 알려 준다
    const bad = badFields(form);
    if (bad.length) {
      showErr(err, `저장하지 못했습니다. 빨갛게 표시한 칸을 고쳐 주세요: ${bad.map((b) => b.text).join(", ")}`);
      bad[0].el.focus();
      return;
    }
    const body = d ? { action: "updateDeal", id: d.id, org: true, ...formValues() } : { action: "createDeal", org: $("#f-org").value, ...formValues() };
    btn.disabled = true;
    btn.textContent = "저장 중…";
    let r, j = {};
    try {
      r = await api(body);
      j = await r.json().catch(() => ({}));
    } catch {
      r = null;
    }
    if (!r || !r.ok || !j.deal) {
      btn.disabled = false;
      btn.textContent = d ? "저장" : "등록";
      return showErr(err, `저장하지 못했습니다. ${r ? j.message || `서버 오류(${r.status})` : "인터넷 연결을 확인해 주세요"}. 적은 내용은 그대로 있으니 다시 눌러 주세요.`);
    }
    replaceDeal(j.deal);
    openDeal(j.deal);
    const t = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
    $("#f-saved").textContent = `✓ ${d ? "저장됨" : "등록됨"} ${t}`;
    toast(d ? "저장됐습니다" : "등록됐습니다");
  });
}
// 고친 칸은 빨간 표시를 바로 지운다
document.addEventListener("input", (e) => e.target.classList?.contains("invalid") && e.target.classList.remove("invalid"));
// 저장 전에 칸마다 확인: 빈 필수 칸, 숫자 칸에 글자·소수, 범위를 벗어난 값. 문제 칸에 빨간 테두리를 붙이고 이름을 돌려준다.
function badFields(form) {
  const els = [...form.elements, ...document.querySelectorAll(`[form="${form.id}"]`)].filter((el) => el.matches?.("input, select, textarea"));
  const out = [];
  for (const el of new Set(els)) {
    el.classList.remove("invalid");
    const v = el.validity;
    if (!v || v.valid) continue;
    const why = v.valueMissing ? "비어 있음" : v.badInput ? "숫자만 입력" : v.rangeUnderflow ? `${el.min} 이상` : v.rangeOverflow ? `${el.max} 이하` : v.stepMismatch ? (el.step && el.step !== "any" ? `${el.step} 단위` : "정수만") : "형식 확인";
    const label = el.getAttribute("aria-label") || form.querySelector(`label[for="${el.id}"]`)?.firstChild?.textContent?.trim() || el.id;
    el.classList.add("invalid");
    const det = el.closest("details");
    if (det) det.open = true;
    out.push({ el, text: `${label}(${why})` });
  }
  return out;
}
// ── 입금 내역(분할 입금)·계산서 나눠 발행. 바꿀 때마다 이 부분만 다시 그린다 (아래 입력란에 적던 내용은 그대로)
function moneyHtml(d) {
  const total = amt(d);
  const pays = d.payments || [];
  const invs = d.invoices || [];
  const left = Math.max(0, total - d.paid_amount);
  const today = kstYmd();
  return `
    <p class="section-title">입금 내역 <span class="hint">${won(d.paid_amount)} / ${won(total)}원${d.contract_amount != null ? " (확정 금액)" : ""}${pays.length ? ` · ${pays.length}회` : ""}${left && d.paid_amount ? ` · 남은 ${won(left)}원` : ""}</span></p>
    <ul class="money-list">${pays
      .map((p) => `<li><span>${p.paid_on ? mdOf(p.paid_on) : "날짜 없음"}</span><b>${won(p.amount)}원</b><span class="hint">${esc(p.memo)}${p.created_by ? ` · ${esc(p.created_by)}` : ""}</span><button type="button" class="link" data-del-pay="${p.id}">삭제</button></li>`)
      .join("") || '<li class="hint">아직 입금 기록이 없습니다. 한 번에 다 들어오면 목록의 \'입금\' 칸만 체크해도 됩니다.</li>'}</ul>
    <div class="money-add"><input type="date" class="input" id="pay-date" value="${today}" aria-label="입금일"><input type="number" class="input num" id="pay-amt" min="1" value="${left || ""}" placeholder="금액" aria-label="입금 금액"><input class="input" id="pay-memo" maxlength="60" placeholder="메모 (예: 1차분)" aria-label="입금 메모"><button type="button" class="btn" id="pay-add">입금 추가</button></div>
    <p class="section-title" style="margin-top:16px">계산서 나눠 발행 <span class="hint">한 번에 발행하면 여기는 비워 두고 위 '계산서 발행 예정일'만 쓰세요</span></p>
    <ul class="money-list">${invs
      .map((i) => `<li><span>${i.plan_date ? `${mdOf(i.plan_date)} 예정` : "날짜 미정"}</span><b>${i.amount ? `${won(i.amount)}원` : ""}</b><button type="button" class="inv ${i.issued_at ? "issued" : dueCls(i.plan_date)}" data-issue="${i.id}" data-v="${i.issued_at ? 0 : 1}" title="${i.issued_at ? esc(`${fullDate(i.issued_at)} ${i.issued_by || ""} 발행`) : "누르면 발행 체크"}">${i.issued_at ? `✓ ${mdOf(kstYmd(new Date(i.issued_at)))} 발행` : "발행 전"}</button><button type="button" class="link" data-del-inv="${i.id}">삭제</button></li>`)
      .join("")}</ul>
    <div class="money-add"><input type="date" class="input" id="inv-date" aria-label="발행 예정일"><input type="number" class="input num" id="inv-amt" min="0" placeholder="금액 (선택)" aria-label="계산서 금액"><button type="button" class="btn" id="inv-add">계산서 추가</button></div>
    <div id="money-err" class="alert alert-err" hidden style="margin-top:8px"></div>`;
}
function wireMoney(d) {
  const box = $("#money");
  const run = async (body) => {
    const r = await api(body);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.deal) return showErr($("#money-err"), j.message || "저장하지 못했습니다.");
    Object.assign(d, j.deal);
    replaceDeal(j.deal);
    box.innerHTML = moneyHtml(d);
    // 자동으로 바뀐 체크(입금·계산서·완료)를 위 진행 단계에도 반영
    document.querySelectorAll("#sheet-body .steps .tick").forEach((t) => {
      const st = d.steps[t.dataset.step];
      t.setAttribute("aria-checked", st ? "true" : "false");
      t.textContent = st ? "✓" : "";
      t.nextElementSibling.querySelector("small").innerHTML = st ? `${fullDate(st.at)} · ${esc(st.by)}` : "&nbsp;";
    });
  };
  box.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.id === "pay-add") return run({ action: "addPayment", dealId: d.id, paidOn: $("#pay-date").value, amount: Number($("#pay-amt").value), memo: $("#pay-memo").value });
    if (b.id === "inv-add") return run({ action: "addInvoice", dealId: d.id, planDate: $("#inv-date").value, amount: Number($("#inv-amt").value) || 0 });
    if (b.dataset.delPay) return confirm("이 입금 기록을 지울까요?") && run({ action: "deletePayment", id: Number(b.dataset.delPay) });
    if (b.dataset.delInv) return confirm("이 계산서 줄을 지울까요?") && run({ action: "deleteInvoice", id: Number(b.dataset.delInv) });
    if (b.dataset.issue) return run({ action: "issueInvoice", id: Number(b.dataset.issue), value: b.dataset.v === "1" });
  });
}

// ── 견적 이력: 같은 기관의 중복 거래(챗봇으로 여러 번 들어온 문의 등)를 이 거래 아래로 합친다. 지우지 않으며 '분리'로 되돌린다.
function historyHtml(d) {
  const merged = d.merged || [];
  const others = DEALS.filter((x) => x.id !== d.id && sameOrgWhy(d, x));
  if (!merged.length && !others.length) return "";
  const src = (x) => ({ chatbot: "챗봇", sheet: "챗봇", sheet_demand: "수요 문의" })[x.source] || "직접";
  return `<div id="history"><p class="section-title">견적 이력 <span class="hint">같은 기관의 문의를 이 거래 아래로 합칩니다. '권수 합산'은 이 거래 권수·금액에 더하고, '이력만'은 기록으로만 둡니다. 원본은 지우지 않습니다</span></p>
    <ul class="money-list">${merged
      .map((m) => `<li class="${isSum(m) ? "sum" : "hist"}"><span>${ymd(m.created_at)}</span><b>${qtyText(m)}권 · ${won(m.total)}원</b><span class="hint">${m.quote_no ? `${esc(m.quote_no)} · ` : ""}${m.org_name && m.org_name !== d.org_name ? `${esc(m.org_name)} · ` : ""}${src(m)}${m.memo ? ` · ${esc(memoSummary(m.memo).slice(0, 40))}` : ""}</span><span class="mode ${isSum(m) ? "on" : "warn"}">${isSum(m) ? "권수 합산됨" : "이력만 (권수 미반영)"}</span><button type="button" class="link" data-mode="${isSum(m) ? "history" : "sum"}" data-id="${m.id}">${isSum(m) ? "이력만으로" : "권수 합산"}</button><button type="button" class="link" data-unmerge="${m.id}">분리</button></li>`)
      .join("")}${others
      .map((x) => `<li class="other"><span>${ymd(x.created_at)}</span><b>${qtyText(x)}권 · ${won(amt(x))}원</b><span class="hint">${x.org_id !== d.org_id ? `${esc(x.org_name)} · ${sameOrgWhy(d, x)} · ` : ""}${src(x)}${x.ignored_at ? " · 무시됨" : ""}${Object.keys(x.steps).length ? " · 체크 기록 있음" : ""}</span><span class="merge-pick">이 거래로 합치기: <button type="button" class="link" data-merge="${x.id}" data-how="sum" title="이 거래 권수·견적 금액에 더해 같이 진행합니다. 원래 견적번호·권수·금액은 메모와 견적 이력에 남습니다">권수 합산(같이 진행)</button> <button type="button" class="link" data-merge="${x.id}" data-how="history" title="권수에는 넣지 않고 기록으로만 둡니다">이력만</button></span></li>`)
      .join("")}</ul><div id="hist-err" class="alert alert-err" hidden style="margin-top:8px"></div></div>`;
}
function wireHistory(d) {
  const box = $("#history");
  if (!box) return;
  box.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const body = b.dataset.merge
      ? { action: "merge", id: Number(b.dataset.merge), into: d.id, mode: b.dataset.how }
      : b.dataset.mode
        ? { action: "mergeMode", id: Number(b.dataset.id), mode: b.dataset.mode }
        : b.dataset.unmerge
          ? { action: "unmerge", id: Number(b.dataset.unmerge) }
          : null;
    if (!body) return;
    const r = await api(body);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return showErr($("#hist-err"), j.message || "처리하지 못했습니다.");
    await loadDeals();
    const nd = DEALS.find((x) => x.id === d.id);
    if (nd) openDeal(nd, "history");
    const sum = body.mode === "sum";
    toast(body.action === "unmerge" ? "따로 떼어 냈습니다" : sum ? "권수·금액에 합산했습니다 (메모에 원래 견적 기록)" : "견적 이력으로만 남겼습니다");
  });
}

// 파일을 끌어다 놓을 곳이 아닌 데 떨어뜨려도 브라우저가 그 파일을 열어 화면을 떠나지 않게 막는다
for (const ev of ["dragover", "drop"]) window.addEventListener(ev, (e) => { if (e.dataTransfer?.types?.includes("Files") && !e.target.closest?.("#file-drop")) e.preventDefault(); });

// ── 택배 라벨: 보내는 곳은 고정, 받는 곳은 기관 주소. 숨은 프레임에서 바로 인쇄 창을 띄운다.
const SENDER = { name: "상상력놀이터 출판사", address: "경기 고양시 일산동구 정발산로 39", tel: "010-8260-3318" };
function printLabel(to) {
  const box = (title, name, lines) => `<section><h2>${title}</h2><p class="name">${esc(name)}</p>${lines.filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join("")}</section>`;
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>택배 라벨</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<style>@page{size:A4;margin:14mm}body{font-family:"Pretendard Variable",sans-serif;margin:0;color:#000}
section{border:2px solid #000;border-radius:6px;padding:8mm 10mm;margin-bottom:10mm}
h2{margin:0 0 4mm;font-size:13pt;font-weight:700;letter-spacing:.1em}
p{margin:0 0 2mm;font-size:18pt;line-height:1.4}.name{font-size:24pt;font-weight:800}
.to{border-width:3px}.to p{font-size:22pt}.to .name{font-size:30pt}</style></head><body>
${box("보내는 곳", SENDER.name, [SENDER.address, SENDER.tel])}
${box("받는 곳", to.org, [to.address, [to.name && `${to.name} 님`, to.phone].filter(Boolean).join("  ")]).replace("<section>", '<section class="to">')}
</body></html>`;
  const f = Object.assign(document.createElement("iframe"), { style: "position:fixed;width:0;height:0;border:0;right:0;bottom:0" });
  document.body.append(f);
  f.contentDocument.open();
  f.contentDocument.write(html);
  f.contentDocument.close();
  const go = () => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 60000); };
  f.contentDocument.fonts ? f.contentDocument.fonts.ready.then(() => setTimeout(go, 150)) : setTimeout(go, 500);
}

// 삭제 확인은 브라우저 대화상자 대신 버튼을 한 번 더 누르게 한다
function confirmDelete(d) {
  const b = $("#f-del");
  if (b.dataset.armed) return true;
  b.dataset.armed = "1";
  b.textContent = "한 번 더 누르면 삭제";
  setTimeout(() => {
    if (b.isConnected) {
      delete b.dataset.armed;
      b.textContent = "삭제";
    }
  }, 4000);
  return false;
}

function wireOrgSuggest() {
  const input = $("#f-org"), list = $("#org-suggest");
  let t, orgs = [];
  input.addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const r = await api({ action: "orgSearch", q: input.value });
      orgs = (await r.json().catch(() => ({}))).orgs || [];
      list.innerHTML = orgs.map((o, i) => `<li data-i="${i}">${esc(o.name)}${o.last_contact?.contact_name ? `<small>${esc(o.last_contact.contact_name)}</small>` : ""}</li>`).join("");
      list.hidden = !orgs.length;
    }, 200);
  });
  input.addEventListener("blur", () => setTimeout(() => (list.hidden = true), 150));
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("li");
    if (!li) return;
    const o = orgs[li.dataset.i];
    input.value = o.name;
    const lc = o.last_contact || {};
    if (!$("#f-contact").value) $("#f-contact").value = lc.contact_name || "";
    if (!$("#f-phone").value) $("#f-phone").value = lc.phone || "";
    if (!$("#f-email").value) $("#f-email").value = lc.email || "";
    if (!$("#f-addr").value) $("#f-addr").value = o.address || "";
    if (!$("#f-inv").value) $("#f-inv").value = o.invoice_email || "";
    list.hidden = true;
  });
}

// ───────────────── 기관 메모 ─────────────────
async function openOrg(orgId) {
  const r = await api({ action: "org", id: orgId });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return;
  const { org, notes, deals } = j;
  const total = deals.reduce((s, d) => s + d.total, 0);
  openSheet(
    `거래 ${deals.length}건 · 합계 ${won(total)}원`,
    org.name,
    `<div><p class="section-title">기관 메모 <span class="hint">모두가 같이 봅니다</span></p>
      <form id="note-form" class="grid"><textarea id="note-body" class="textarea" placeholder="예: 계산서는 연초에 발행 요청, 담당자 교체됨"></textarea>
      <div><button class="btn btn-primary btn-sm">메모 남기기</button></div></form></div>
     <div class="notes" id="notes">${notes.map(noteHtml).join("") || '<div class="note hint">아직 메모가 없습니다.</div>'}</div>
     <div><p class="section-title">지난 거래</p><div class="notes">${deals
       .map((d) => `<div class="note"><div class="meta"><span>${fullDate(d.created_at)}</span><span>${won(d.total)}원</span></div>${qtyText(d)}권 ${isDone(d) ? "· 완료" : ""}</div>`)
       .join("")}</div></div>`,
  );
  $("#note-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rr = await api({ action: "addNote", id: org.id, body: $("#note-body").value });
    if (rr.ok) {
      DEALS.forEach((d) => d.org_id === org.id && d.note_count++);
      renderDeals();
      openOrg(org.id);
    }
  });
  $("#notes").addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-note]");
    if (!b) return;
    if (!b.dataset.armed) {
      b.dataset.armed = "1";
      b.textContent = "한 번 더";
      return;
    }
    await api({ action: "deleteNote", id: Number(b.dataset.note) });
    DEALS.forEach((d) => d.org_id === org.id && d.note_count--);
    renderDeals();
    openOrg(org.id);
  });
}
const noteHtml = (n) => `<div class="note"><div class="meta"><span>${esc(n.author)} · ${fullDate(n.created_at)}</span><button type="button" data-note="${n.id}">삭제</button></div>${esc(n.body)}</div>`;

// ── 시작
(async () => {
  const j = await (await api()).json().catch(() => ({}));
  $("#loading").hidden = true;
  if (!j.user) {
    $("#login").hidden = false;
    if (j.configured === false) showErr($("#login-err"), "아직 팀 비밀번호가 설정되지 않았습니다.");
    return;
  }
  PRODUCTS = j.products;
  $("#me").textContent = j.user.name;
  $("#q-lines").innerHTML = PRODUCTS.map(
    (p) => `<tr><td>${shortName(p)}</td>
      <td><input id="q-qty-${p.id}" class="input num" type="number" min="0" step="1" placeholder="0"></td>
      <td><input id="q-price-${p.id}" class="input num" type="number" min="0" step="10" value="${p.price}"></td>
      <td class="num" id="q-amt-${p.id}"></td></tr>`,
  ).join("");
  $("#app").hidden = false;
  refreshQuote();
  if (j.db) {
    loadDeals();
    loadCompanies();
    if (location.hash === "#chats") go("chats"); // 주소 끝에 #chats 를 붙이면 채팅 기록 화면으로 바로 연다
  }
  else {
    $("#db-missing").hidden = false;
    $("#deals-wrap").hidden = true;
  }
})();

// ───────────────── 기존 구글 시트 가져오기 (한 번만) ─────────────────
// 구글 시트에서 복사하면 칸은 탭, 줄은 줄바꿈, 칸 안 줄바꿈은 큰따옴표로 감싸진다.
function parseTsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === "\t") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
$("#import-sheet").addEventListener("click", () => {
  openSheet("한 번만 하면 됩니다", "기존 구글 시트 가져오기", `<form id="import-form" class="grid">
    <p class="hint" style="margin:0">구글 시트에서 탭 하나를 머리글 줄까지 포함해 통째로 선택하고(Ctrl+A) 복사해 아래에 붙여 넣어 주세요. 탭마다 한 번씩 하면 됩니다.</p>
    <ul class="hint" style="margin:0;padding-left:18px"><li><b>견적요청</b> 탭: 거래 목록에 들어갑니다. 이미 있는 접수번호와 '테스트' 기관은 건너뜁니다.</li><li><b>수요 문의</b> 탭: 줄마다 거래와 기관 메모로 들어갑니다. 같은 줄은 두 번 들어가지 않습니다.</li></ul>
    <textarea id="import-text" class="input" rows="10" style="height:200px;font-size:12px" placeholder="여기에 붙여 넣기"></textarea>
    <div id="import-msg" class="alert" hidden></div>
    <div><button class="btn btn-primary">가져오기</button></div></form>`);
  $("#import-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#import-msg");
    const rows = parseTsv($("#import-text").value);
    e.submitter.disabled = true;
    try {
      const r = await api({ action: "importSheet", rows });
      const j = await r.json().catch(() => ({}));
      msg.hidden = false;
      if (!r.ok || j.kind === "unknown") {
        msg.className = "alert alert-err";
        msg.textContent = j.message || "머리글 줄을 찾지 못했습니다. 견적요청 또는 수요 문의 탭을 머리글까지 포함해 복사해 주세요.";
        return;
      }
      msg.className = "alert alert-info";
      msg.textContent = j.kind === "quote" ? `거래 ${j.added}건을 가져왔습니다. ${j.skipped}줄은 건너뛰었습니다.` : `거래 ${j.dealsAdded}건, 기관 메모 ${j.added}건을 가져왔습니다.`;
      $("#import-text").value = "";
      loadDeals();
    } finally {
      e.submitter.disabled = false;
    }
  });
});

// ── 거래별 파일
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
function renderFiles(d, files) {
  $("#files").innerHTML = files.length
    ? files
        .map(
          (f) => `<li><button type="button" class="link" data-get="${f.id}">${esc(f.name)}</button><span class="hint">${kb(f.size)} · ${esc(f.uploaded_by)} · ${fullDate(f.created_at)}</span><button type="button" class="link danger" data-del="${f.id}">삭제</button></li>`,
        )
        .join("")
    : '<li class="hint">아직 올린 파일이 없습니다.</li>';
  const dd = DEALS.find((x) => x.id === d.id);
  if (dd && dd.file_count !== files.length) {
    dd.file_count = files.length;
    renderDeals();
  }
}
async function wireFiles(d) {
  const err = $("#file-err");
  const r = await api({ action: "files", dealId: d.id });
  const j = await r.json().catch(() => ({}));
  if (!$("#files")) return;
  renderFiles(d, j.files || []);
  $("#files").addEventListener("click", async (e) => {
    const g = e.target.closest("[data-get]");
    const del = e.target.closest("[data-del]");
    if (g) return download({ action: "getFile", id: Number(g.dataset.get) }, err, g);
    if (del) {
      if (del.dataset.armed !== "1") {
        del.dataset.armed = "1";
        del.textContent = "한 번 더 누르면 삭제";
        return;
      }
      await api({ action: "deleteFile", id: Number(del.dataset.del) });
      const r2 = await api({ action: "files", dealId: d.id });
      renderFiles(d, (await r2.json().catch(() => ({}))).files || []);
    }
  });
  async function upload(files) {
    showErr(err, "");
    const status = $("#file-status");
    for (const file of files) {
      if (file.size > 3 * 1024 * 1024) {
        showErr(err, `${file.name}: 3MB 이하 파일만 올릴 수 있습니다.`);
        continue;
      }
      if (status) status.textContent = `${file.name} 올리는 중…`;
      const data = await new Promise((ok, no) => {
        const fr = new FileReader();
        fr.onload = () => ok(String(fr.result).split(",")[1] || "");
        fr.onerror = no;
        fr.readAsDataURL(file);
      });
      const r3 = await api({ action: "uploadFile", dealId: d.id, name: file.name, mime: file.type, data });
      const j3 = await r3.json().catch(() => ({}));
      if (!r3.ok) showErr(err, `${file.name}: ${j3.message || "올리지 못했습니다."}`);
      else {
        renderFiles(d, j3.files || []);
        const cur = DEALS.find((x) => x.id === d.id);
        if (cur) replaceDeal({ ...cur, file_count: (j3.files || []).length });
      }
    }
    if (status) status.textContent = "";
  }
  $("#file-input").addEventListener("change", async (e) => {
    await upload([...e.target.files]);
    e.target.value = "";
  });
  // 끌어다 놓기: 파일 칸 위로 가져오면 테두리가 바뀌고, 놓으면 바로 올라간다
  const zone = $("#file-drop");
  let depth = 0;
  zone.addEventListener("dragenter", (e) => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); depth++; zone.classList.add("over"); } });
  zone.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
  zone.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; zone.classList.remove("over"); } });
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    depth = 0;
    zone.classList.remove("over");
    if (e.dataTransfer?.files?.length) upload([...e.dataTransfer.files]);
  });
}

// ───────────────── 채팅 기록 (홈페이지 챗봇 대화) ─────────────────
// 구글 시트 '대화목록'·'대화내용' 탭과 같은 내용. 왼쪽에서 대화를 고르면 오른쪽에 주고받은 말이 보인다.
let CHATS = [];
let CHAT_TAB = "all";
let CHAT_ID = "";
const chatTime = (iso) =>
  new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const chatDay = (iso) =>
  new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric", weekday: "short" }).format(new Date(iso));
async function loadChats() {
  const r = await api({ action: "chats", q: $("#chat-search").value.trim() });
  if (r.status === 401) return location.reload();
  const j = await r.json().catch(() => ({}));
  CHATS = j.chats || [];
  renderChats();
  if (!CHAT_ID && CHATS[0]) openChat(CHATS[0].id);
}
function renderChats() {
  const quoted = CHATS.filter((c) => c.quote_no);
  $("#chat-tabs [data-ctab=all] .count").textContent = CHATS.length;
  $("#chat-tabs [data-ctab=quote] .count").textContent = quoted.length;
  const list = CHAT_TAB === "quote" ? quoted : CHATS;
  $("#chat-empty").hidden = list.length > 0;
  $("#chat-list").innerHTML = list
    .map(
      (c) => `<li data-chat="${esc(c.id)}" aria-selected="${c.id === CHAT_ID}" class="${c.quote_no ? "has-quote" : ""}">
        <div class="top"><span class="org ${c.org ? "" : "none"}">${esc(c.org || "소속 미입력")}${c.contact_name ? ` <small class="hint">${esc(c.contact_name)}</small>` : ""}</span><time>${ymd(c.last_at)} ${chatTime(c.last_at)}</time></div>
        ${c.quote_no ? `<div class="quote-line"><span class="chip quote">✓ 견적 요청</span><span>${esc(c.quote_no)}</span>${c.deal_id ? `<span class="hint">· 거래 목록에 있음</span>` : ""}</div>` : ""}
        <div class="q">${esc(c.first_q || "")}</div>
        <div class="meta"><span>메시지 ${c.msgs}</span>${c.email ? `<span>· ${esc(c.email)}</span>` : ""}</div>
      </li>`,
    )
    .join("");
}
async function openChat(id, quoteNo) {
  const r = await api({ action: "chat", id: id || "", quoteNo: quoteNo || "" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    $("#chat-view").innerHTML = `<div class="empty">${esc(j.message || "대화를 불러오지 못했습니다.")}</div>`;
    return;
  }
  const c = j.chat;
  CHAT_ID = c.id;
  document.querySelectorAll("#chat-list li").forEach((li) => li.setAttribute("aria-selected", li.dataset.chat === CHAT_ID));
  const facts = [["담당자", c.contact_name], ["연락처", c.phone], ["이메일", c.email]].filter(([, v]) => v);
  let day = "";
  const body = j.messages
    .map((m) => {
      const d = chatDay(m.at);
      const sep = d !== day ? `<div class="chat-day">${(day = d)}</div>` : "";
      const t = `<small>${chatTime(m.at)}</small>`;
      if (m.sys_text) return `${sep}<div class="bubble sys">${esc(m.sys_text)}${t}</div>`;
      return `${sep}${m.user_text ? `<div class="who user">방문자</div><div class="bubble user">${esc(m.user_text)}${t}</div>` : ""}${m.bot_text ? `<div class="who bot">챗봇</div><div class="bubble bot">${esc(m.bot_text)}${t}</div>` : ""}`;
    })
    .join("");
  $("#chat-view").innerHTML = `<div class="chat-head"><div><h2>${esc(c.org || "소속 미입력")}${c.quote_no ? ` <span class="chip quote big">✓ 견적 요청 ${esc(c.quote_no)}</span>` : ` <span class="chip">견적 요청 없음</span>`}</h2><dl>${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl></div>
      ${c.deal_id ? `<button type="button" class="btn btn-sm" id="chat-deal">거래 열기</button>` : ""}</div>
    <div class="chat-body">${body || `<div class="empty">주고받은 말이 없습니다.</div>`}</div>`;
  const b = $("#chat-view .chat-body");
  b.scrollTop = b.scrollHeight;
  $("#chat-deal")?.addEventListener("click", () => {
    const d = DEALS.find((x) => x.id === c.deal_id);
    if (!d) return toast("거래 목록에서 찾지 못했습니다 (합쳐졌거나 지워진 거래일 수 있습니다).");
    openDeal(d);
  });
}
$("#chat-list").addEventListener("click", (e) => {
  const li = e.target.closest("[data-chat]");
  if (li) openChat(li.dataset.chat);
});
$("#chat-tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ctab]");
  if (!b) return;
  CHAT_TAB = b.dataset.ctab;
  document.querySelectorAll("#chat-tabs [data-ctab]").forEach((x) => x.setAttribute("aria-pressed", x === b));
  renderChats();
});
let chatSearchTimer;
$("#chat-search").addEventListener("input", () => {
  clearTimeout(chatSearchTimer);
  chatSearchTimer = setTimeout(loadChats, 300);
});
// 거래 창에서 '챗봇 대화 보기'를 누르면 이 화면으로 넘어와 그 대화를 연다
async function showChatFor(quoteNo) {
  closeSheet();
  CHAT_ID = "__pending";
  go("chats");
  await openChat("", quoteNo);
}
$("#import-chats").addEventListener("click", () => {
  openSheet("처음 한 번만", "구글 시트 대화 기록 가져오기", `<form id="chat-import-form" class="grid">
    <p class="hint" style="margin:0">구글 시트 <b>노인 워크북 문의</b>에서 <b>대화목록</b> 탭과 <b>대화내용</b> 탭을 하나씩, 머리글 줄까지 통째로 선택(Ctrl+A)해 복사한 뒤 아래에 붙여 넣고 가져오기를 눌러 주세요.</p>
    <ul class="hint" style="margin:0;padding-left:18px"><li>여러 번 가져와도 같은 줄은 한 번만 들어갑니다.</li><li>지금부터 새로 오는 대화는 자동으로 여기에 쌓입니다. 시트에도 계속 기록됩니다.</li></ul>
    <textarea id="chat-import-text" class="input" rows="10" style="height:200px;font-size:12px" placeholder="여기에 붙여 넣기"></textarea>
    <div id="chat-import-msg" class="alert" hidden></div>
    <div><button class="btn btn-primary">가져오기</button></div></form>`);
  $("#chat-import-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#chat-import-msg");
    e.submitter.disabled = true;
    try {
      const r = await api({ action: "importChats", rows: parseTsv($("#chat-import-text").value) });
      const j = await r.json().catch(() => ({}));
      msg.hidden = false;
      if (!r.ok || j.kind === "unknown") {
        msg.className = "alert alert-err";
        msg.textContent = j.message || "머리글 줄(대화번호로 시작)을 찾지 못했습니다. 대화목록 또는 대화내용 탭을 머리글까지 포함해 복사해 주세요.";
        return;
      }
      msg.className = "alert alert-info";
      msg.textContent = j.kind === "list" ? `대화 ${j.added}건의 기관·담당자 정보를 넣었습니다.` : `대화 ${j.sessions}건에서 말 ${j.added}줄을 가져왔습니다.${j.skipped ? ` ${j.skipped}줄은 이미 있어 건너뛰었습니다.` : ""}`;
      $("#chat-import-text").value = "";
      loadChats();
    } finally {
      e.submitter.disabled = false;
    }
  });
});
