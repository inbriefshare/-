const $ = (s) => document.querySelector(s);
const won = (n) => Number(n || 0).toLocaleString("ko-KR");
let PRODUCTS = [];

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
    $("#q-ship-hint").textContent = `규칙대로면 ${q.suggestedShipping ? won(q.suggestedShipping) + "원 (" + q.boxes + "박스)" : "무료"}`;
    facts.innerHTML = [
      ["총 권수", `${won(q.totalQty)}권`],
      ["도서 금액", `${won(q.itemsTotal)}원`],
      q.discount ? [`할인 ${q.discountRate}%`, `-${won(q.discount)}원`] : null,
      ["택배비", q.shipping ? `${won(q.shipping)}원` : "무료"],
    ]
      .filter(Boolean)
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join("") + `<div class="total"><dt>합계</dt><dd>${won(q.total)}원</dd></div>`;
  }, 250);
}
$("#quote-form").addEventListener("input", refreshQuote);
$("#quote-form").addEventListener("submit", (e) => {
  e.preventDefault();
  download({ action: "quotePdf", ...quoteInput() }, $("#q-err"), $("#q-download"));
});

// ── 견적 요청서
$("#rfq-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const qty = {};
  for (const p of PRODUCTS) qty[p.id] = Number($(`#r-qty-${p.id}`).value) || 0;
  download(
    {
      action: "rfqPdf",
      vendor: $("#r-vendor").value,
      project: $("#r-project").value,
      qty,
      color: $("#r-color").value,
      dueDate: $("#r-due").value,
      note: $("#r-note").value,
    },
    $("#r-err"),
    e.submitter,
  );
});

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
  $("#r-qty").innerHTML = PRODUCTS.map(
    (p) => `<div class="field"><label for="r-qty-${p.id}">${shortName(p)} 부수</label><input id="r-qty-${p.id}" class="input num" type="number" min="0" step="1" placeholder="0"></div>`,
  ).join("");
  $("#app").hidden = false;
  refreshQuote();
})();
