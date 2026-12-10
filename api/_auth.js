// 관리자 화면 로그인: 팀 비밀번호 하나로 여러 명이 쓰고, 이름은 기록용으로 받는다.
// 환경변수: ADMIN_PASSCODE(팀 비밀번호). 선택: ADMIN_SECRET(쿠키 서명 키, 없으면 비밀번호로 서명)
import { createHmac, timingSafeEqual } from "node:crypto";

const COOKIE = "adm";
const DAYS = 30;

function key() {
  return process.env.ADMIN_SECRET || `pass:${process.env.ADMIN_PASSCODE || ""}`;
}
function sign(v) {
  return createHmac("sha256", key()).update(v).digest("base64url");
}
function safeEq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function checkPasscode(input) {
  const pass = process.env.ADMIN_PASSCODE;
  return Boolean(pass) && safeEq(input || "", pass);
}

export function loginCookie(name) {
  const exp = Date.now() + DAYS * 86400000;
  const v = `${exp}.${Buffer.from(name, "utf8").toString("base64url")}`;
  return `${COOKIE}=${v}.${sign(v)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAYS * 86400}`;
}
export const logoutCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

// 로그인되어 있으면 {name}, 아니면 null
export function currentUser(req) {
  if (!process.env.ADMIN_PASSCODE) return null;
  const raw = String(req.headers.cookie || "")
    .split(/;\s*/)
    .find((c) => c.startsWith(`${COOKIE}=`));
  if (!raw) return null;
  const parts = raw.slice(COOKIE.length + 1).split(".");
  if (parts.length !== 3) return null;
  const [exp, name, sig] = parts;
  if (!safeEq(sig, sign(`${exp}.${name}`))) return null;
  if (!(Number(exp) > Date.now())) return null;
  return { name: Buffer.from(name, "base64url").toString("utf8") };
}
