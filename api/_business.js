// ─────────────────────────────────────────────────────────────
// 견적서에 들어가는 사업자 정보, 상품, 가격 규칙
// 따옴표 안의 글자와 숫자만 고치면 견적서와 챗봇 계산에 반영됩니다.
// 직인 이미지는 공개 저장소에 두지 않고 Vercel 환경변수 STAMP_PNG_BASE64에 넣습니다.
// ─────────────────────────────────────────────────────────────

export const SUPPLIER = {
  regNo: "128-38-98557",
  company: "인브리프 커뮤니케이션",
  brand: "도서출판 상상력놀이터",
  ceo: "이도원",
  address: "경기도 고양시 일산동구 정발산로 39 대양빌딩 607호",
  tel: "070-8227-4024",
  fax: "050-7711-3316",
  mobile: "010-8260-3318",
  email: "mango4024@naver.com",
  bank: "신한은행",
  account: "110-458-772833",
  holder: "이도원",
};

// 상품 목록 (id는 바꾸지 마세요)
export const PRODUCTS = [
  { id: "v1", name: "사례와 활동으로 알아보는 안전사고예방 1권 (생활교통안전편)", hours: 3, price: 5000 },
  { id: "v2", name: "사례와 활동으로 알아보는 안전사고예방 2권 (자연재난 보건안전편)", hours: 2, price: 3000 },
  { id: "v3", name: "사례와 활동으로 알아보는 안전사고예방 3권 (안전사고 발생 시 대처요령·건강한 노인일자리 활동편)", hours: 2, price: 3000 },
];
// 흑백판: 운영 대시보드(견적·거래)에서만 쓴다. 홈페이지 견적(챗봇)은 위 컬러판만.
// 기본 단가 4,100원(1·2·3권 같음, 2026-12-14 사용자). 거래마다 '단가 조정'에서 바꿀 수 있다.
export const BW_PRODUCTS = [
  { id: "b1", name: "사례와 활동으로 알아보는 안전사고예방 1권 흑백 (생활교통안전편)", hours: 3, price: 4100 },
  { id: "b2", name: "사례와 활동으로 알아보는 안전사고예방 2권 흑백 (자연재난 보건안전편)", hours: 2, price: 4100 },
  { id: "b3", name: "사례와 활동으로 알아보는 안전사고예방 3권 흑백 (안전사고 발생 시 대처요령·건강한 노인일자리 활동편)", hours: 2, price: 4100 },
];
export const ADMIN_PRODUCTS = [...PRODUCTS, ...BW_PRODUCTS];

export const RULES = {
  freeShippingMinQty: 201, // 총 권수가 이 이상이면 택배비 무료 (200권 이하는 박스당 택배비)
  shippingFee: 7000, // 박스당 택배비
  perBox: { v1: 45, v2: 60, v3: 60, b1: 45, b2: 60, b3: 60 }, // 한 박스에 들어가는 권수
  validDays: 30, // 견적 유효기간(일)
  maxQtyPerItem: 100000,
};

// 권수 {v1, v2, v3}를 받아 견적 금액을 계산한다. 금액 계산은 항상 이 함수만 쓴다.
export function computeQuote(qty, products = PRODUCTS) {
  const lines = [];
  let totalQty = 0;
  for (const p of products) {
    const n = Number(qty?.[p.id]) || 0;
    if (!Number.isInteger(n) || n < 0 || n > RULES.maxQtyPerItem) {
      throw new Error(`invalid quantity for ${p.id}`);
    }
    if (n > 0) {
      lines.push({ id: p.id, name: p.name, hours: p.hours, qty: n, listPrice: p.price });
      totalQty += n;
    }
  }
  // 수량 할인은 없다. 몇 권이든 정가로 계산한다.
  for (const l of lines) {
    l.unitPrice = l.listPrice;
    l.amount = l.unitPrice * l.qty;
  }
  const itemsTotal = lines.reduce((s, l) => s + l.amount, 0);
  // 박스 수: 1권은 45권, 2·3권은 60권이 한 박스. 섞이면 차지하는 비율을 더해 올림한다.
  const filled = lines.reduce((s, l) => s + l.qty / RULES.perBox[l.id], 0);
  const boxes = totalQty > 0 ? Math.ceil(filled - 1e-9) : 0;
  const shipping = totalQty > 0 && totalQty < RULES.freeShippingMinQty ? boxes * RULES.shippingFee : 0;
  return {
    lines,
    totalQty,
    itemsTotal,
    boxes,
    shipping,
    total: itemsTotal + shipping,
  };
}

// 관리자 화면용 견적 계산: 권수·단가·할인율·택배비를 직접 정한다.
// company를 주면 그 업체의 기본 단가·택배 규칙·부가세·절사 규칙을 쓴다 (없으면 위의 인브리프 규칙).
// prices를 비우면 기본 단가, shipping을 비우면 규칙으로 계산한 택배비를 쓴다.
// 할인은 도서 금액에만 적용하고 원 단위 이하는 버린다.
export function computeCustomQuote({ qty, prices, discountRate, shipping, company } = {}) {
  const base = computeQuote(qty, ADMIN_PRODUCTS);
  const rule = company?.rules || {};
  for (const l of base.lines) {
    let p = prices?.[l.id];
    if (p === undefined || p === null || p === "") p = rule.prices?.[l.id];
    if (p !== undefined && p !== null && p !== "") {
      const n = Number(p);
      if (!Number.isInteger(n) || n < 0 || n > 1000000) throw new Error(`invalid price for ${l.id}`);
      l.unitPrice = n;
      l.amount = n * l.qty;
    }
  }
  const itemsTotal = base.lines.reduce((s, l) => s + l.amount, 0);
  const rate = Number(discountRate) || 0;
  if (rate < 0 || rate > 100) throw new Error("invalid discount rate");
  const discount = Math.floor((itemsTotal * rate) / 100);
  const perBox = rule.shipPerBox ?? RULES.shippingFee;
  const freeMin = rule.freeShipMinQty ?? RULES.freeShippingMinQty;
  const suggested = base.totalQty === 0 ? 0 : freeMin > 0 && base.totalQty >= freeMin ? 0 : base.boxes * perBox;
  let ship = suggested;
  if (shipping !== undefined && shipping !== null && shipping !== "") {
    ship = Number(shipping);
    if (!Number.isInteger(ship) || ship < 0 || ship > 10000000) throw new Error("invalid shipping");
  }
  const supply = itemsTotal - discount + ship;
  const vatRate = Number(rule.vatRate) || 0;
  const vat = Math.floor((supply * vatRate) / 100);
  const roundTo = Number(rule.roundDownTo) || 0;
  const gross = supply + vat;
  const total = roundTo > 1 ? Math.floor(gross / roundTo) * roundTo : gross;
  return {
    ...base,
    itemsTotal,
    discountRate: rate,
    discount,
    suggestedShipping: suggested,
    shipping: ship,
    shipPerBox: perBox,
    supply,
    vatRate,
    vat,
    roundAdj: gross - total,
    total,
  };
}
