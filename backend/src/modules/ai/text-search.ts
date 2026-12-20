/**
 * text-search.ts — BM25 thuần cho tiếng Việt + đọc số tiền. Không chạm DB.
 *
 * Tách khỏi retrieval.ts để test được thuần và để phần I/O (Prisma) không bị
 * kéo vào mỗi lần chấm điểm chuỗi.
 *
 * Hai luồng term:
 *   - Có dấu (NFC): phân biệt "mấy" / "máy", "giá" / "giao".
 *   - Bỏ dấu: khách gõ không dấu vẫn khớp ("may ghi am").
 * Bigram âm tiết để cụm "máy ghi âm" không bị nhiễu bởi âm tiết đơn.
 *
 * Điều kiện vào kết quả (khi câu khách CÓ dấu): phải khớp ít nhất một term
 * có dấu hoặc một bigram. Một khớp unigram bỏ dấu lẻ loi không đủ tư cách —
 * nhờ vậy "mấy tiền" không kéo về mọi sản phẩm "máy …".
 */

const K1 = 1.5;
const B = 0.75;

/**
 * Hư từ tiếng Việt, lưu ở dạng đã bỏ dấu để lọc được cả hai luồng.
 * Không có danh sách này thì một chữ "có"/"không" trong câu khách đủ làm mọi
 * kịch bản (và mọi mô tả sản phẩm) "khớp".
 * Cố ý KHÔNG đưa "may" vào đây: "máy" và "mấy" cùng bỏ dấu thành "may" nên
 * phải để luật bigram/≥2 term xử lý.
 */
const STOPWORDS: Record<string, true> = {
  a: true, ah: true, anh: true, ba: true, ban: true, bao: true, bay: true, ben: true,
  bi: true, boi: true, bon: true, cac: true, cach: true, chi: true, cho: true,
  chung: true, co: true, con: true, cua: true, cung: true, da: true, dang: true,
  dau: true, de: true, den: true, di: true, do: true, duoc: true, em: true, gi: true,
  gio: true, hay: true, hoac: true, hon: true, khi: true, khong: true, kia: true,
  la: true, lai: true, lam: true, lau: true, len: true, ma: true, mai: true,
  minh: true, moi: true, mot: true, muoi: true, muon: true, nao: true, nay: true,
  ne: true, nen: true, neu: true, nguoi: true, nhe: true, nhieu: true, nhung: true,
  nhu: true, noi: true, oi: true, phai: true, qua: true, ra: true, rat: true,
  roi: true, sao: true, se: true, sau: true, su: true, tai: true, the: true,
  thi: true, toi: true, tren: true, trong: true, truoc: true, tu: true, va: true,
  vai: true, van: true, vao: true, vay: true, ve: true, vi: true, voi: true,
  xuong: true, hai: true, nam: true, tam: true, chin: true,
};

/** Bỏ dấu tiếng Việt + hạ chữ thường. Dùng cho luồng không dấu. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function nfcLower(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

function words(text: string, folded: boolean): string[] {
  const base = folded ? fold(text) : nfcLower(text);
  return base.replace(/[^\p{L}\p{N}\s]+/gu, ' ').split(/\s+/).filter(Boolean);
}

function bigrams(list: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < list.length - 1; i += 1) out.push(`${list[i]}_${list[i + 1]}`);
  return out;
}

type Stream = {
  df: Map<string, number>;
  tf: Map<string, Map<number, number>>;
  lens: number[];
  avg: number;
};

function buildStream(docs: string[][]): Stream {
  const df = new Map<string, number>();
  const tf = new Map<string, Map<number, number>>();
  const lens: number[] = [];

  docs.forEach((terms, index) => {
    lens.push(terms.length);
    const seen = new Set<string>();
    for (const term of terms) {
      let row = tf.get(term);
      if (!row) { row = new Map<number, number>(); tf.set(term, row); }
      row.set(index, (row.get(index) ?? 0) + 1);
      seen.add(term);
    }
    for (const term of seen) df.set(term, (df.get(term) ?? 0) + 1);
  });

  const avg = lens.reduce((sum, len) => sum + len, 0) / Math.max(1, lens.length);
  return { df, tf, lens, avg };
}

export type Index = {
  n: number;
  accUni: Stream;
  accBi: Stream;
  foldUni: Stream;
  foldBi: Stream;
  /* Tên riêng của từng document (tên sản phẩm / tiêu đề kịch bản) để cộng điểm
     khi khách nhắc đúng tên — BM25 thuần sẽ thiên vị document ngắn. Giữ cả hai
     luồng để không khớp nhầm khi khách gõ có dấu ("mấy" ≠ "máy"). */
  titleTokens: Array<{ acc: string[]; fold: string[] }>;
};

export function buildIndex(texts: string[], titles: string[] = []): Index {
  const acc = texts.map((text) => words(text, false));
  const fld = texts.map((text) => words(text, true));
  return {
    n: texts.length,
    accUni: buildStream(acc),
    accBi: buildStream(acc.map(bigrams)),
    foldUni: buildStream(fld),
    foldBi: buildStream(fld.map(bigrams)),
    titleTokens: texts.map((_, i) => {
      const title = titles[i] ?? '';
      return { acc: [...new Set(words(title, false))], fold: [...new Set(words(title, true))] };
    }),
  };
}

function termScore(stream: Stream, term: string, docIndex: number, n: number): number {
  const row = stream.tf.get(term);
  if (!row) return 0;
  const freq = row.get(docIndex);
  if (!freq) return 0;
  const df = stream.df.get(term) ?? 0;
  const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
  const dl = stream.lens[docIndex] || 1;
  return (idf * (freq * (K1 + 1))) / (freq + K1 * (1 - B + (B * dl) / stream.avg));
}

/** Chấm điểm toàn bộ document theo query. Chỉ trả document đủ điều kiện. */
export function rankIndex(index: Index, query: string): Array<{ index: number; score: number }> {
  const terms = (folded: boolean) => [...new Set(words(query, folded))];
  const pairs = (folded: boolean) => [...new Set(bigrams(words(query, folded)))];
  const content = (list: string[]) => list.filter((term) => STOPWORDS[fold(term)] !== true);
  const queryAcc = content(terms(false));
  const queryFold = content(terms(true));
  const queryAccBi = pairs(false);
  const queryFoldBi = pairs(true);
  const queryAccSet = new Set(queryAcc);
  const queryFoldSet = new Set(queryFold);
  const queryHasDiacritics = nfcLower(query) !== fold(query);
  const n = index.n;
  const out: Array<{ index: number; score: number }> = [];

  for (let i = 0; i < n; i += 1) {
    let score = 0;
    let accHits = 0;
    let bigramHit = false;
    let foldHits = 0;

    for (const term of queryAcc) {
      const s = termScore(index.accUni, term, i, n);
      if (s > 0) { accHits += 1; score += s; }
    }
    for (const term of queryAccBi) {
      const s = termScore(index.accBi, term, i, n);
      if (s > 0) { bigramHit = true; score += 1.5 * s; }
    }
    for (const term of queryFold) {
      const s = termScore(index.foldUni, term, i, n);
      if (s > 0) { foldHits += 1; score += 0.4 * s; }
    }
    for (const term of queryFoldBi) {
      const s = termScore(index.foldBi, term, i, n);
      if (s > 0) { bigramHit = true; score += 0.7 * s; }
    }

    const title = index.titleTokens[i] ?? { acc: [], fold: [] };
    const titleHits = (queryHasDiacritics ? title.acc : title.fold)
      .filter((token) => (queryHasDiacritics ? queryAccSet : queryFoldSet).has(token))
      .length;

    /* Đủ tư cách khi: khớp cụm (bigram), hoặc nhắc đúng tên riêng, hoặc có
       từ 2 term nội dung trở lên. Một chữ "có"/"giờ" không đủ. */
    const contentHits = queryHasDiacritics ? accHits : foldHits;
    const qualified = bigramHit || titleHits >= 1 || contentHits >= 2;
    if (qualified && score > 0) out.push({ index: i, score: score + titleHits });
  }

  return out.sort((a, b) => b.score - a.score);
}

/* ── Đọc số tiền ───────────────────────────────────────────────────────── */

const MONEY_WITH_UNIT = /(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(nghìn|ngàn|nghin|ngan|triệu|trieu|tỷ|ty|k|tr|đồng|dong|vnd|đ)(?![\p{L}])(\d)?/giu;
const MONEY_GROUPED = /\b\d{1,3}(?:\.\d{3}){2,}\b/g;
/* Khoảng giá kiểu "900.000–2.200.000đ": regex có đơn vị chỉ bắt được mốc cuối,
 * nên phải đọc thêm mốc đầu, nếu không cận dưới bị coi là số bịa. */
const MONEY_RANGE = /(\d{1,3}(?:[.,]\d{3})+|\d+)\s*[-–—~]\s*(\d{1,3}(?:[.,]\d{3})+|\d+)\s*(?:đ|đồng|dong|vnd)(?![\p{L}])/giu;
/* Câu trả lời báo khoảng giá ("từ 450.000đ đến 850.000đ", "1-2 triệu"). Hai mốc
 * có thể đều là giá thật nên phép so số bịa không bắt được; cần nhận diện riêng. */
const MONEY_SPAN = /(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(?:nghìn|ngàn|nghin|ngan|triệu|trieu|tr|k|đồng|dong|vnd|đ)?\s*(?:-|–|—|~|đến|tới|den|toi)\s*(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(?:nghìn|ngàn|nghin|ngan|triệu|trieu|tỷ|ty|k|tr|đồng|dong|vnd|đ)(?![\p{L}])/iu;

export function hasMoneyRange(text: string): boolean {
  return MONEY_SPAN.test(text);
}

/**
 * Rút mọi số tiền trong text và quy về đồng.
 * "500k" → 500000; "1,5tr" → 1500000; "3tr5" → 3500000; "2.990.000đ" → 2990000.
 */
export function extractMoneyValues(text: string): number[] {
  const out: number[] = [];

  for (const match of text.matchAll(MONEY_WITH_UNIT)) {
    const raw = match[1];
    const base = /^\d{1,3}(?:[.,]\d{3})+$/.test(raw)
      ? Number(raw.replace(/[.,]/g, ''))
      : raw.includes(',')
        ? Number(raw.replace(/\./g, '').replace(',', '.'))
        : Number(raw);
    if (!Number.isFinite(base)) continue;

    const unit = fold(match[2]);
    const multiplier = unit === 'ty' ? 1e9 : unit === 'tr' || unit === 'trieu' ? 1e6 : unit === 'k' || unit === 'nghin' || unit === 'ngan' ? 1e3 : 1;
    let value = base * multiplier;
    if (match[3] && multiplier >= 1e6) value += (Number(match[3]) / 10) * multiplier;
    out.push(Math.round(value));
  }

  for (const match of text.matchAll(MONEY_RANGE)) {
    for (const side of [match[1], match[2]]) {
      const raw = side ?? '';
      const value = /^\d{1,3}(?:[.,]\d{3})+$/.test(raw) ? Number(raw.replace(/[.,]/g, '')) : Number(raw.replace('.', ''));
      if (Number.isFinite(value) && value > 0) out.push(Math.round(value));
    }
  }

  for (const match of text.matchAll(MONEY_GROUPED)) {
    out.push(Number(match[0].replace(/\./g, '')));
  }

  return [...new Set(out)];
}
