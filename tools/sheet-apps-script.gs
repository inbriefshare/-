/**
 * 노인일자리 워크북 챗봇문의 기록 (Google Apps Script)
 *
 * 설치: script.google.com에서 새 프로젝트 → 이 코드 전체 붙여넣기
 *       → SECRET 값을 Vercel 환경변수 SHEET_WEBHOOK_SECRET과 똑같이 바꾸기, SHEET_ID에 시트 ID 넣기
 *       → setup 한 번 실행(시트·서식·드라이브 권한 준비)
 *       → 배포 → 새 배포 → 유형: 웹 앱, 실행: 나, 액세스: 모든 사용자 → 배포
 *       → 나온 웹 앱 URL을 Vercel 환경변수 SHEET_WEBHOOK_URL에 넣기
 *
 * 시트 구성 (없으면 자동으로 만든다)
 *   대화목록 : 대화 1건당 한 줄. '대화 보기'를 누르면 대화내용의 해당 대화로 이동
 *   대화내용 : 대화별로 묶여 있다. 한 줄 = 한 번 주고받은 말 (왼쪽 기관, 오른쪽 챗봇)
 *   견적요청 : 견적 요청 1건당 한 줄. 소속 이름을 누르면 그 기관의 대화로 이동.
 *              '메일 발송'(미발송/발송)과 '처리상태'는 담당자가 직접 고른다
 */

const SECRET = "여기에_비밀값";
// 시트 주소의 /d/와 /edit 사이 값. 기존 업무 시트에 넣어도 챗봇 탭 3개만 맨 뒤에 추가된다.
const SHEET_ID = "";
const TITLE = "노인일자리 워크북 챗봇문의 기록";
// 최종 견적서 PDF를 만드는 사이트 주소
const SITE = "https://xn--9d0bv2f91if5d3rotoart6a0om68f.kr";

const LIST = "대화목록";
const LOG = "대화내용";
const QUOTES = "견적요청";

const HEAD = {
  [LIST]: ["대화번호", "시작", "마지막", "소속", "담당자", "연락처", "이메일", "메시지 수", "견적요청", "첫 질문", "대화 보기"],
  [LOG]: ["대화번호", "시각", "기관(방문자)", "챗봇"],
  [QUOTES]: ["접수시각", "접수번호", "소속 (누르면 대화)", "담당자", "연락처", "이메일", "1권", "2권", "3권", "총 권수", "배송비 (직접 입력)", "합계", "메일 발송", "처리상태", "대화 보기", "최종 견적서", "견적서 만들기", "문의사항"],
};
const WIDTH = {
  [LIST]: [110, 130, 130, 160, 80, 110, 170, 70, 70, 260, 80],
  [LOG]: [90, 130, 380, 460],
  [QUOTES]: [130, 130, 170, 80, 110, 170, 60, 60, 60, 70, 110, 90, 90, 90, 80, 170, 100, 280],
};

// 대화내용 색
const C_HEAD = "#DCE3EC"; // 대화 시작 줄
const C_USER = "#FFF3D6"; // 기관(방문자) 말
const C_BOT = "#E7F0FE"; // 챗봇 답변
const C_SYS = "#E6F4EA"; // 견적 접수 같은 알림
const C_INPUT = "#FFF8C5"; // 담당자가 직접 적는 칸
const PENDING = "숫자 확인 후 오른쪽 칸을 체크하면 만들어져요";
const STALE = "숫자가 바뀌었어요 · 다시 체크해 주세요";
const MAKE_COL = 17; // '견적서 만들기' 체크칸
const MEMO_COL = 18; // 방문자가 적은 기타 문의사항
const PRICE = { v1: 5000, v2: 3000, v3: 3000 }; // 합계 칸 계산용 (사이트의 정가와 같게)

// 총 권수·합계를 수량·배송비 칸에서 바로 계산하는 식과 체크칸을 넣는다
function setRowFormulas_(qs, row) {
  qs.getRange(row, 10).setFormula(`=N(G${row})+N(H${row})+N(I${row})`);
  qs.getRange(row, 12).setFormula(
    `=IF(K${row}="","",N(G${row})*${PRICE.v1}+N(H${row})*${PRICE.v2}+N(I${row})*${PRICE.v3}+K${row})`,
  );
  qs.getRange(row, 11).setBackground(C_INPUT).setNumberFormat("#,##0");
  qs.getRange(row, MAKE_COL).insertCheckboxes().uncheck();
}
const MAIL_COL = 13;
const STATUS_COL = 14;

function ss_() {
  return SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActive();
}

function sheet_(name) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name, ss.getSheets().length); // 맨 뒤에 붙인다
    sh.getRange(1, 1, 1, HEAD[name].length).setValues([HEAD[name]]).setFontWeight("bold").setBackground("#EDF2FA");
    sh.setFrozenRows(1);
    WIDTH[name].forEach((w, i) => sh.setColumnWidth(i + 1, w));
    if (name === LOG) formatLogSheet_(sh);
    if (name === QUOTES) formatQuoteSheet_(sh);
  }
  // 나중에 늘어난 머리글 칸을 채운다 (기존 시트용)
  const head = HEAD[name];
  if (sh.getLastColumn() < head.length) {
    for (let i = sh.getLastColumn(); i < head.length; i++) {
      sh.getRange(1, i + 1).setValue(head[i]).setFontWeight("bold").setBackground("#EDF2FA");
      sh.setColumnWidth(i + 1, WIDTH[name][i]);
    }
  }
  return sh;
}

function formatLogSheet_(sh) {
  sh.getRange("C:D").setWrap(true);
  sh.getRange("A:D").setVerticalAlignment("top");
  sh.getRange("A:B").setFontColor("#8A929C").setFontSize(9);
}

// 메일 발송: 미발송/발송 고르기 + 색 구분
function formatQuoteSheet_(sh) {
  const mail = sh.getRange(2, MAIL_COL, sh.getMaxRows() - 1, 1);
  mail.setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(["미발송", "발송"], true).setAllowInvalid(false).build(),
  );
  const status = sh.getRange(2, STATUS_COL, sh.getMaxRows() - 1, 1);
  status.setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(["대기", "진행중", "완료", "취소"], true).setAllowInvalid(true).build(),
  );
  const rules = sh.getConditionalFormatRules().filter((r) => {
    const a1 = r.getRanges().map((x) => x.getA1Notation()).join();
    return !/^M|^N/.test(a1);
  });
  const rule = (range, text, bg, fg) =>
    SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(text).setBackground(bg).setFontColor(fg).setBold(true).setRanges([range]).build();
  rules.push(
    rule(mail, "발송", "#D4EDDA", "#1E6B34"),
    rule(mail, "미발송", "#FDE2E1", "#B3261E"),
    rule(status, "완료", "#D4EDDA", "#1E6B34"),
    rule(status, "진행중", "#FFF3D6", "#8A5A00"),
    rule(status, "취소", "#EEEEEE", "#777777"),
  );
  sh.setConditionalFormatRules(rules);
  mail.setHorizontalAlignment("center");
  status.setHorizontalAlignment("center");
  sh.getRange(2, 12, sh.getMaxRows() - 1, 1).setNumberFormat("#,##0");
}

function now_() {
  return Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd HH:mm:ss");
}

function findRows_(sh, col, value) {
  if (sh.getLastRow() < 1) return [];
  return sh
    .getRange(1, col, sh.getLastRow(), 1)
    .createTextFinder(value)
    .matchEntireCell(true)
    .findAll()
    .map((r) => r.getRow());
}

const q_ = (s) => String(s).replace(/"/g, '""');

function viewLink_(sid, label) {
  const gid = sheet_(LOG).getSheetId();
  return `=HYPERLINK("#gid=${gid}&range=A"&MATCH("${q_(sid)}",'${LOG}'!A:A,0),"${q_(label || "대화 보기")}")`;
}

function headText_(org, name) {
  return "■ " + (org ? org + (name ? " · " + name + " 담당자" : "") : "새 대화 (소속 미입력)");
}

// 대화내용 시트에 줄을 넣는다. rows: [{user, bot}] 또는 [{sys}]
function addMessages_(sid, rows) {
  const sh = sheet_(LOG);
  const found = findRows_(sh, 1, sid);
  let at;
  if (!found.length) {
    at = sh.getLastRow() + 1;
    if (at > 2) {
      sh.insertRowsAfter(at - 1, 1); // 대화 사이 빈 줄
      at++;
    }
    sh.getRange(at, 1, 1, 4).setValues([[sid, now_(), headText_(), ""]]);
    sh.getRange(at, 3, 1, 2).merge();
    sh.getRange(at, 1, 1, 4).setBackground(C_HEAD).setFontWeight("bold");
    sh.getRange(at, 1, 1, 2).setFontWeight("normal");
  } else {
    at = Math.max.apply(null, found);
  }
  sh.insertRowsAfter(at, rows.length);
  rows.forEach((r, i) => {
    const row = at + 1 + i;
    const range = sh.getRange(row, 1, 1, 4);
    range.breakApart().setFontWeight("normal").setBackground(null);
    if (r.sys) {
      range.setValues([[sid, now_(), r.sys, ""]]);
      sh.getRange(row, 3, 1, 2).merge().setBackground(C_SYS).setFontWeight("bold").setHorizontalAlignment("center");
    } else {
      range.setValues([[sid, now_(), r.user || "", r.bot || ""]]);
      sh.getRange(row, 3).setBackground(C_USER).setHorizontalAlignment("left");
      sh.getRange(row, 4).setBackground(r.bot ? C_BOT : null).setHorizontalAlignment("left");
    }
  });
}

function setLogHead_(sid, org, name) {
  if (!org) return;
  const sh = sheet_(LOG);
  const found = findRows_(sh, 1, sid);
  if (found.length) sh.getRange(Math.min.apply(null, found), 3).setValue(headText_(org, name));
}

function upsertList_(sid, info) {
  const sh = sheet_(LIST);
  const found = findRows_(sh, 1, sid);
  let row;
  if (!found.length) {
    row = sh.getLastRow() + 1;
    sh.getRange(row, 1, 1, 3).setValues([[sid, now_(), now_()]]);
    sh.getRange(row, 8).setValue(0);
    sh.getRange(row, 9).setValue("");
    if (info.firstQuestion) sh.getRange(row, 10).setValue(info.firstQuestion);
    sh.getRange(row, 11).setFormula(viewLink_(sid));
  } else {
    row = found[0];
    sh.getRange(row, 3).setValue(now_());
  }
  const set = (col, v) => v && sh.getRange(row, col).setValue(v);
  set(4, info.org);
  set(5, info.name);
  set(6, info.phone && "'" + String(info.phone).replace(/^'/, ""));
  set(7, info.email);
  if (info.addMessages) sh.getRange(row, 8).setValue((Number(sh.getRange(row, 8).getValue()) || 0) + info.addMessages);
  if (info.quote) sh.getRange(row, 9).setValue("요청함");
  if (info.org) {
    const v = sh.getRange(row, 4, 1, 2).getValues()[0];
    setLogHead_(sid, v[0], v[1]);
  }
}

// 견적서 PDF를 드라이브의 '상상력놀이터 견적서' 폴더에 저장한다. 시트에서 누구나 열 수 있게 '링크가 있는 사람 보기'로 공유한다.
const PDF_FOLDER = "상상력놀이터 견적서";
function savePdf_(name, base64, replaceKey) {
  const it = DriveApp.getFoldersByName(PDF_FOLDER);
  const folder = it.hasNext() ? it.next() : DriveApp.createFolder(PDF_FOLDER);
  if (replaceKey) {
    // 같은 접수번호의 예전 견적서는 휴지통으로 (배송비를 고쳐 다시 만든 경우)
    const old = folder.searchFiles(`title contains '${replaceKey}' and trashed = false`);
    while (old.hasNext()) old.next().setTrashed(true);
  }
  const fileName = String(name).slice(0, 150);
  const blob = Utilities.newBlob(Utilities.base64Decode(base64), "application/pdf", "quote.pdf");
  const file = folder.createFile(blob);
  file.setName(fileName); // blob 이름에 한글을 넣으면 깨지므로 만든 뒤 이름을 바꾼다
  // 공유는 폴더의 '링크가 있는 모든 사용자 보기' 설정을 이어받는다 (파일마다 setSharing을 부르면 '액세스 거부' 오류가 난다)
  return file.getUrl();
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.secret !== SECRET) return out_({ ok: false, error: "forbidden" });
    const sid = String(d.sessionId || "unknown").slice(0, 64);
    const f = d.form || {};

    if (d.type === "chat") {
      addMessages_(sid, [{ user: String(d.user || ""), bot: String(d.bot || "") }]);
      upsertList_(sid, { firstQuestion: d.user, addMessages: d.bot ? 2 : 1, org: f.org, name: f.name, phone: f.phone, email: f.email });
    } else if (d.type === "quote") {
      const c = d.customer || {};
      const q = d.quote || {};
      const qty = d.qty || {};
      const qs = sheet_(QUOTES);
      qs.appendRow([
        now_(), d.quoteNo, c.org, c.name, "'" + (c.phone || ""), c.email,
        qty.v1 || 0, qty.v2 || 0, qty.v3 || 0, q.totalQty || 0, "", "",
        d.mailed ? "발송" : "미발송", "대기", "", PENDING,
      ]);
      const qrow = qs.getLastRow();
      // 합계 = 도서 금액 + 담당자가 적은 배송비. 배송비 칸은 노란색으로 표시하고 자동 계산값을 메모로 남긴다.
      const items = q.itemsTotal != null ? q.itemsTotal : (q.total || 0) - (q.shipping || 0);
      setRowFormulas_(qs, qrow);
      const ship = qs.getRange(qrow, 11);
      if (q.boxes) ship.setNote(`참고(자동 계산): ${q.boxes}박스 기준 ${Number(q.suggestedShipping || 0).toLocaleString("ko-KR")}원
도서 금액 ${Number(items).toLocaleString("ko-KR")}원`);
      qs.getRange(qrow, 16).setFontColor("#8A929C");
      if (c.memo) qs.getRange(qrow, MEMO_COL).setValue(String(c.memo).slice(0, 500)).setWrap(true);
      if (sid !== "unknown") {
        qs.getRange(qrow, 3).setFormula(viewLink_(sid, c.org || "대화 보기"));
        qs.getRange(qrow, 15).setFormula(viewLink_(sid));
      }
      addMessages_(sid, [{ sys: `견적 요청 접수 ${d.quoteNo} · 총 ${q.totalQty}권 · 도서 금액 ${Number(q.itemsTotal != null ? q.itemsTotal : q.total || 0).toLocaleString("ko-KR")}원 · 배송비 입력 후 최종 견적서 발송 예정${c.name ? ` · 담당 ${c.name} ${c.phone || ""}` : ""}${c.memo ? `\n문의사항: ${String(c.memo).slice(0, 500)}` : ""}` }]);
      upsertList_(sid, { org: c.org, name: c.name, phone: c.phone, email: c.email, quote: true, addMessages: 1 });
    }
    return out_({ ok: true });
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return out_({ ok: true, service: "sangsang-chat-log" });
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// 처음 한 번 실행: 챗봇 탭 만들기, 서식 적용, 드라이브 권한 승인 (파일 제목·기존 탭은 바꾸지 않는다)
function setup() {
  [LIST, LOG, QUOTES].forEach(sheet_);
  formatQuoteSheet_(sheet_(QUOTES));
  DriveApp.getRootFolder();
}

// 한 번만 실행: 예전 형식(한 줄 = 메시지 하나)의 기록을 새 형식으로 바꾸고, 견적요청의 기존 줄도 새 형식에 맞춘다
function migrate() {
  setup();
  const ss = ss_();

  // 대화목록에서 대화번호별 소속·담당자
  const who = {};
  const lsh = sheet_(LIST);
  if (lsh.getLastRow() > 1) {
    lsh.getRange(2, 1, lsh.getLastRow() - 1, 5).getValues().forEach((r) => (who[r[0]] = { org: r[3], name: r[4] }));
  }

  // 대화내용 다시 쓰기
  const old = ss.getSheetByName(LOG);
  const rows = old && old.getLastRow() > 1 ? old.getRange(2, 1, old.getLastRow() - 1, 4).getValues() : [];
  const order = [];
  const bySid = {};
  rows.forEach(([sid, time, sender, text]) => {
    if (!sid) return;
    if (!bySid[sid]) {
      bySid[sid] = [];
      order.push(sid);
    }
    bySid[sid].push({ time, sender: String(sender), text: String(text) });
  });
  if (old) old.setName(LOG + "_예전_" + Utilities.formatDate(new Date(), "Asia/Seoul", "MMddHHmm"));
  const sh = sheet_(LOG); // 새 형식으로 새로 만든다
  const out = [];
  const kinds = [];
  order.forEach((sid, i) => {
    if (i > 0) {
      out.push(["", "", "", ""]);
      kinds.push("blank");
    }
    const msgs = bySid[sid];
    const w = who[sid] || {};
    out.push([sid, msgs[0].time, headText_(w.org, w.name), ""]);
    kinds.push("head");
    for (let k = 0; k < msgs.length; k++) {
      const m = msgs[k];
      if (m.sender.indexOf("대화 시작") >= 0) continue;
      if (m.sender === "방문자") {
        const next = msgs[k + 1];
        const bot = next && next.sender === "챗봇" ? next.text : "";
        if (bot) k++;
        out.push([sid, m.time, m.text, bot]);
        kinds.push("turn");
      } else if (m.sender === "챗봇") {
        out.push([sid, m.time, "", m.text]);
        kinds.push("turn");
      } else {
        out.push([sid, m.time, m.text, ""]);
        kinds.push("sys");
      }
    }
  });
  if (out.length) {
    if (sh.getMaxRows() < out.length + 1) sh.insertRowsAfter(sh.getMaxRows(), out.length + 1 - sh.getMaxRows());
    sh.getRange(2, 1, out.length, 4).setValues(out);
    kinds.forEach((k, i) => {
      const row = i + 2;
      if (k === "head") {
        sh.getRange(row, 3, 1, 2).merge();
        sh.getRange(row, 1, 1, 4).setBackground(C_HEAD);
        sh.getRange(row, 3).setFontWeight("bold");
      } else if (k === "sys") {
        sh.getRange(row, 3, 1, 2).merge().setBackground(C_SYS).setFontWeight("bold").setHorizontalAlignment("center");
      } else if (k === "turn") {
        if (out[i][2]) sh.getRange(row, 3).setBackground(C_USER);
        if (out[i][3]) sh.getRange(row, 4).setBackground(C_BOT);
      }
    });
  }

  // 대화목록·견적요청의 '대화 보기' 링크를 새 시트로 다시 건다
  if (lsh.getLastRow() > 1) {
    lsh.getRange(2, 1, lsh.getLastRow() - 1, 1).getValues().forEach((r, i) => {
      if (r[0]) lsh.getRange(i + 2, 11).setFormula(viewLink_(r[0]));
    });
  }
  const qs = sheet_(QUOTES);
  if (qs.getLastRow() > 1) {
    const n = qs.getLastRow() - 1;
    const mail = qs.getRange(2, MAIL_COL, n, 1).getValues();
    const forms = qs.getRange(2, 15, n, 1).getFormulas();
    const orgs = qs.getRange(2, 3, n, 1).getValues();
    for (let i = 0; i < n; i++) {
      const row = i + 2;
      if (mail[i][0] === "발송됨") qs.getRange(row, MAIL_COL).setValue("발송");
      const m = /MATCH\("([^"]+)"/.exec(forms[i][0] || "");
      if (m) {
        qs.getRange(row, 15).setFormula(viewLink_(m[1]));
        qs.getRange(row, 3).setFormula(viewLink_(m[1], orgs[i][0] || "대화 보기"));
      }
    }
  }
  return "ok";
}

// 운영 시작 전 시험 기록을 모두 지울 때만 직접 실행: 세 탭의 기록 줄을 지우고(머리글·서식은 유지),
// 드라이브 '상상력놀이터 견적서' 폴더의 PDF를 휴지통으로 옮긴다(30일 안에 복구 가능).
function resetAllRecords() {
  [LIST, LOG, QUOTES].forEach((name) => {
    const sh = sheet_(name);
    const last = sh.getLastRow();
    if (last > 1) {
      sh.getRange(2, 1, sh.getMaxRows() - 1, sh.getMaxColumns()).breakApart();
      sh.deleteRows(2, last - 1);
    }
  });
  formatQuoteSheet_(sheet_(QUOTES));
  let trashed = 0;
  const it = DriveApp.getFoldersByName(PDF_FOLDER);
  if (it.hasNext()) {
    const files = it.next().getFiles();
    while (files.hasNext()) {
      files.next().setTrashed(true);
      trashed++;
    }
  }
  return "rows cleared, pdf trashed: " + trashed;
}


// ── 최종 견적서 ─────────────────────────────────────────────
// 견적요청 탭의 '배송비 (직접 입력)' 칸(K열)에 금액을 적으면 그 줄의 최종 견적서 PDF를 만든다.
// 처음 한 번 installTrigger를 실행해 두어야 한다.
function onQuoteEdit(e) {
  const r = e && e.range;
  if (!r || r.getSheet().getName() !== QUOTES || r.getRow() < 2) return;
  const qs = r.getSheet();
  for (let row = r.getRow(); row <= r.getLastRow(); row++) {
    if (r.getColumn() <= MAKE_COL && r.getLastColumn() >= MAKE_COL && qs.getRange(row, MAKE_COL).getValue() === true) {
      makeFinal_(row);
      qs.getRange(row, MAKE_COL).uncheck();
    } else if (r.getColumn() <= 11 && r.getLastColumn() >= 7) {
      // 수량·배송비를 고쳤다: 이미 만든 견적서가 있으면 다시 만들라고 표시만 한다
      const p = qs.getRange(row, 16);
      if (p.getFormula() || p.getValue() === STALE) p.setValue(STALE).setFontColor("#B3261E");
    }
  }
}

function makeFinal_(row) {
  const qs = sheet_(QUOTES);
  const v = qs.getRange(row, 1, 1, 16).getValues()[0];
  const shown = qs.getRange(row, 1, 1, 16).getDisplayValues()[0];
  const cell = qs.getRange(row, 16);
  if (!v[1]) return;
  if (v[10] === "" || v[10] === null) {
    cell.setValue("배송비를 먼저 적어 주세요 (무료면 0)").setFontColor("#B3261E");
    return;
  }
  const shipping = Number(v[10]);
  if (!Number.isInteger(shipping) || shipping < 0) {
    cell.setValue("배송비는 0 이상의 숫자로 적어 주세요").setFontColor("#B3261E");
    return;
  }
  cell.setValue("만드는 중…").setFontColor("#8A929C");
  SpreadsheetApp.flush();
  const date = v[0] instanceof Date ? v[0].toISOString() : String(v[0]).replace(" ", "T") + "+09:00";
  try {
    const res = UrlFetchApp.fetch(SITE + "/api/quote", {
      method: "post",
      contentType: "application/json",
      muteHttpExceptions: true,
      payload: JSON.stringify({
        action: "final",
        secret: SECRET,
        quoteNo: v[1],
        date: date,
        customer: { org: shown[2], name: v[3], phone: String(v[4]).replace(/^'/, ""), email: v[5] },
        qty: { v1: Number(v[6]) || 0, v2: Number(v[7]) || 0, v3: Number(v[8]) || 0 },
        shipping: shipping,
      }),
    });
    const out = JSON.parse(res.getContentText());
    if (!out.ok) throw new Error(out.message || "HTTP " + res.getResponseCode());
    const url = savePdf_(out.pdfName, out.pdfBase64, v[1]);
    cell.setFormula(`=HYPERLINK("${url}","최종 견적서 PDF")`).setFontColor(null);
  } catch (err) {
    cell.setValue("만들기 실패: " + String(err.message || err).slice(0, 80)).setFontColor("#B3261E");
  }
}

// 처음 한 번 실행: 배송비 입력을 감지하는 트리거를 만들고, 견적요청 머리글을 새 형식으로 맞춘다
function installTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "onQuoteEdit")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("onQuoteEdit").forSpreadsheet(ss_()).onEdit().create();
  const qs = sheet_(QUOTES);
  qs.getRange(1, 1, 1, HEAD[QUOTES].length).setValues([HEAD[QUOTES]]);
  WIDTH[QUOTES].forEach((w, i) => qs.setColumnWidth(i + 1, w));
  qs.getRange(1, 11).setBackground(C_INPUT);
  return "trigger installed";
}

// 시각 칸을 시:분:초까지 표시한다 (다른 시트에서 기록을 옮겨 온 경우)
function formatTimes() {
  sheet_(LIST).getRange("B:C").setNumberFormat("yyyy-mm-dd hh:mm:ss");
  sheet_(LOG).getRange("B:B").setNumberFormat("yyyy-mm-dd hh:mm:ss");
  sheet_(QUOTES).getRange("A:A").setNumberFormat("yyyy-mm-dd hh:mm:ss");
  return "ok";
}

// 한 번만 실행: 견적요청 탭을 '체크해서 만들기' 방식으로 바꾼다 (기존 줄의 PDF 링크는 그대로 둔다)
function upgradeManualPdf() {
  const qs = sheet_(QUOTES);
  qs.getRange(1, 1, 1, HEAD[QUOTES].length).setValues([HEAD[QUOTES]]).setFontWeight("bold").setBackground("#EDF2FA");
  qs.getRange(1, 11).setBackground(C_INPUT);
  WIDTH[QUOTES].forEach((w, i) => qs.setColumnWidth(i + 1, w));
  qs.getRange(1, MAKE_COL).setNote("수량·배송비를 확인한 뒤 체크하면 그 숫자로 최종 견적서 PDF를 만들어요. 만든 뒤 체크는 자동으로 풀려요.");
  for (let row = 2; row <= qs.getLastRow(); row++) {
    if (!qs.getRange(row, 2).getValue()) continue;
    setRowFormulas_(qs, row);
    const p = qs.getRange(row, 16);
    if (!p.getFormula()) p.setValue(PENDING).setFontColor("#8A929C");
  }
  qs.getRange(2, MAKE_COL, qs.getMaxRows() - 1, 1).setHorizontalAlignment("center");
  return "ok";
}

// 한 번만 실행: 견적서 폴더와 이미 만든 PDF를 '링크가 있는 사람 보기'로 공유한다
function sharePdfLinks() {
  const it = DriveApp.getFoldersByName(PDF_FOLDER);
  if (!it.hasNext()) return "no folder";
  const folder = it.next();
  folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return "folder shared (files inherit)";
}
