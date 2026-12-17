import Anthropic from "@anthropic-ai/sdk";
import { waitUntil } from "@vercel/functions";
import { SYSTEM_PROMPT } from "./_prompt.js"; // 챗봇 지침은 이 파일에서 고친다
import { logToSheet, SESSION_RE } from "./_sheet.js";
import { logChat } from "./_db.js";

// 상상력놀이터 노인일자리 안전교육 워크북 페이지용 상담 챗봇.
// 브라우저(chatbot.js)가 대화 기록을 보내면 Claude 답변 한 개를 돌려주고, 그 한 턴을 구글 시트와 운영 DB에 기록한다.

const MODEL = process.env.CLAUDE_MODEL || "claude-haiku-5-5";
const MAX_TURNS = 30; // 대화 기록 최대 메시지 수
const MAX_CHARS = 1000; // 메시지 하나의 최대 글자 수
const PHONE = "010-8260-3318";

const client = new Anthropic(); // ANTHROPIC_API_KEY 환경변수 사용

// 견적 요청 확인 카드를 띄우는 도구. 금액 계산과 접수는 /api/quote가 한다.
const TOOLS = [
  {
    name: "submit_quote_request",
    description:
      "소속 기관, 담당자 성함, 연락처, 이메일, 권별 수량을 대화로 모두 받았을 때 호출한다. 기타 문의사항을 말했으면 memo에 넣는다. 화면 위 견적 카드에 값이 채워지고 방문자가 '견적 요청하기'를 누르면 접수된다. 대화에서 들은 값만 넣고 지어내지 않는다.",
    input_schema: {
      type: "object",
      properties: {
        org: { type: "string", description: "소속 기관명" },
        name: { type: "string", description: "담당자 성함" },
        phone: { type: "string", description: "담당자 연락처 (전화번호)" },
        email: { type: "string", description: "견적서를 받을 이메일" },
        memo: { type: "string", description: "기타 문의사항 (납품 희망일, 배송지 등). 말하지 않았으면 비워 둔다" },
        v1: { type: "integer", description: "1권 권수 (없으면 0)" },
        v2: { type: "integer", description: "2권 권수 (없으면 0)" },
        v3: { type: "integer", description: "3권 권수 (없으면 0)" },
      },
    },
  },
];
const FORM_REPLY = "말씀해 주신 내용을 위 견적 카드에 채워 두었습니다. 확인하신 뒤 '견적 요청하기'를 눌러 주시면 됩니다.";
const FALLBACK_REPLY = `이 내용은 담당자가 직접 안내해 드리겠습니다. 견적 카드를 보내 주시면 접수 후 궁금한 점도 함께 문의하실 수 있습니다. 급하시면 전화(${PHONE})로 편하게 문의 주세요.`;

// 같은 인스턴스 안에서의 간단한 사용 제한 (IP당 10분에 40회)
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (list.length >= 40) return true;
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return false;
}

function cleanMessages(raw) {
  if (!Array.isArray(raw)) return null;
  const msgs = raw
    .filter(
      (m) =>
        m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim(),
    )
    .slice(-MAX_TURNS)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== "user") return null;
  return msgs;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "POST only" });
  }

  const messages = cleanMessages(req.body?.messages);
  if (!messages) return res.status(400).json({ error: "invalid messages" });
  const sessionId = SESSION_RE.test(req.body?.sessionId || "") ? req.body.sessionId : "unknown";

  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  if (rateLimited(ip)) {
    return res.status(200).json({ reply: `질문이 너무 많이 들어오고 있습니다. 잠시 후 다시 시도하시거나 전화(${PHONE})로 문의해 주세요.`, error: true });
  }

  const userText = messages[messages.length - 1].content;
  const PRODUCT_NOTE = {
    v1: "1권(생활교통안전 편)",
    v2: "2권(자연재난 보건안전 편)",
    v3: "3권(안전사고 발생 시 대처요령·건강한 노인일자리 활동 편)",
  };
  const product = PRODUCT_NOTE[req.body?.context?.product];
  // 화면 상태(견적 접수 여부, 카드에 이미 적은 칸)를 지침 맨 아래에 붙인다. 챗봇이 접수 뒤에도 카드 입력을 권하는 일을 막는다.
  const ctx = req.body?.context || {};
  const FIELD = { org: "소속 기관", name: "담당자 성함", phone: "연락처", email: "이메일", qty: "권수" };
  const filled = Array.isArray(ctx.filled) ? ctx.filled.filter((f) => FIELD[f]).map((f) => FIELD[f]) : [];
  const quoteNo = typeof ctx.submitted === "string" && /^Q-[\w-]{1,30}$/.test(ctx.submitted) ? ctx.submitted : "";
  const state = [];
  if (product) {
    state.push(`- 이 방문자는 페이지에서 ${product} 견적 버튼을 누르고 들어왔습니다. 권수를 물을 때 이 권을 먼저 제안하되, 다른 권도 함께 주문할 수 있다고 안내합니다. 방문자가 다른 권의 수량만 말하면 이 권은 0권입니다. 수량은 방문자가 권을 짚어 말한 대로만 넣습니다.`);
  }
  if (quoteNo) {
    state.push(`- 이 방문자는 이미 견적 요청을 접수했습니다(접수번호 ${quoteNo}). 담당자가 택배비를 포함한 최종 견적서를 이메일로 보낼 예정입니다. 3-1번대로 답합니다.`);
  } else if (filled.length) {
    const missing = Object.values(FIELD).filter((f) => !filled.includes(f));
    state.push(`- 아직 접수 전입니다. 카드에 적은 칸: ${filled.join(", ")}. ${missing.length ? `빈 칸: ${missing.join(", ")}.` : "필수 칸을 모두 적었으니 '견적 요청하기'만 누르면 됩니다."}`);
  } else {
    state.push("- 아직 접수 전이고 카드에 적은 칸이 없습니다.");
  }
  const system = `${SYSTEM_PROMPT}

# 현재 상태 (화면에서 자동으로 알려 주는 정보)
${state.join("\n")}`;
  // 미리보기 배포에서 qa- 로 시작하는 시험 대화는 시트에 남기지 않는다 (예상 질문 점검용)
  const skipLog = process.env.VERCEL_ENV !== "production" && sessionId.startsWith("qa-");
  // 시트(백업)와 운영 DB(관리자 화면 '채팅 기록') 두 곳에 남긴다
  const record = (bot, form) =>
    !skipLog && waitUntil(Promise.all([logToSheet({ type: "chat", sessionId, user: userText, bot, form }), logChat({ sessionId, user: userText, bot, form })]));

  try {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      system,
      tools: TOOLS,
      messages,
    });

    if (response.stop_reason === "refusal") {
      record(FALLBACK_REPLY + " (안전 필터로 답변 거절됨)");
      return res.status(200).json({ reply: FALLBACK_REPLY });
    }

    const text = response.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n\n")
      // 모델이 가끔 영어·일본어로 된 속생각(답을 어떻게 쓸지 메모)을 답 앞에 섞는다. 답은 항상 한국어이므로
      // 일본 글자가 들어간 줄, 한글보다 영어가 많은 줄(영어 15자 이상)은 버린다. 메일 주소·URL은 영어로 세지 않는다.
      .split(/\n/)
      .filter((line) => {
        if (/[぀-ヿ]/.test(line)) return false;
        const latin = (line.replace(/[\w.+-]+@[\w-]+\.[\w.]+|https?:\/\/\S+/g, "").match(/[A-Za-z]/g) || []).length;
        const hangul = (line.match(/[가-힣]/g) || []).length;
        return latin < 15 || hangul > latin;
      })
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/\*\*(.+?)\*\*/g, "$1") // 챗봇 창은 마크다운을 그리지 않으므로 굵게·제목 기호를 지운다
      .replace(/^#{1,6}\s+/gm, "")
      .trim();

    const formCall = response.content.find((b) => b.type === "tool_use" && b.name === "submit_quote_request");
    if (formCall) {
      const form = { ...(formCall.input || {}) };
      // 모델이 방문자가 말하지 않은 권에도 같은 수량을 넣는 일이 있다 (예: 3권 버튼으로 들어와 "1권 302권"이라 했는데 3권에도 302).
      // 방문자 메시지에 "1권/2권/3권"이 한 번이라도 나오면, 언급되지 않은 권의 수량은 0으로 고친다. ("302권"의 "2권"은 세지 않는다)
      // "1, 3권", "1·2·3권", "1권이랑 3권"도 알아듣고, "전권·모두·전부·세 권"처럼 묶어 말하면 고치지 않는다.
      const said = new Set();
      let all = false;
      for (const m of messages) {
        if (m.role !== "user") continue;
        if (/전권|모두|전부|다\s*(?:해|주|필요|같)|세\s*권|세\s*종류|권마다|권별로\s*똑같/.test(m.content)) all = true;
        const re = /(?<!\d)([123](?:\s*(?:,|·|ㆍ|\/|와|과|및|이랑|랑|하고)\s*[123])*)\s*권/g;
        for (const hit of m.content.matchAll(re)) for (const d of hit[1].match(/[123]/g)) said.add(`v${d}`);
      }
      if (said.size && !all) for (const v of ["v1", "v2", "v3"]) if (!said.has(v) && form[v]) form[v] = 0;
      const reply = text || FORM_REPLY;
      record(reply + " [확인 카드 표시]", form);
      return res.status(200).json({ reply, form });
    }

    const reply = text || FALLBACK_REPLY;
    record(text ? reply : `${reply} (모델 답이 비어 있음: ${response.stop_reason})`);
    return res.status(200).json({ reply });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) {
      console.error("rate limited", error.message);
    } else if (error instanceof Anthropic.AuthenticationError) {
      console.error("invalid ANTHROPIC_API_KEY");
    } else if (error instanceof Anthropic.APIError) {
      console.error(`API error ${error.status}:`, error.message);
    } else {
      console.error(error);
    }
    // 시트에서 원인을 바로 볼 수 있게 오류 종류를 함께 남긴다 (키·메시지 본문은 남기지 않음)
    const why = error instanceof Anthropic.APIError ? `API ${error.status ?? "연결"} ${error.constructor.name}` : String(error?.name || "Error");
    record(`(오류로 답변하지 못함: ${why})`);
    return res.status(200).json({ reply: FALLBACK_REPLY, error: true });
  }
}
