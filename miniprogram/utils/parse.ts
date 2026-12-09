/**
 * 文本解析工具：
 * 1. parseDatesFromText —— 拍照 OCR 出来的包装文字 → 生产日期 / 到期日 / 保质期天数
 * 2. parseQuickItems    —— 一句话速录「牛奶2盒 鸡蛋一打 西兰花」→ 多个物品
 * 纯函数、不依赖 wx，便于单元测试。
 */

export interface ParsedDates {
  expireDate: string | null;
  produceDate: string | null;
  shelfLifeDays: number | null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidYMD(y: number, m: number, d: number): boolean {
  if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function toYMD(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return toYMD(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
}

interface DateHit {
  ymd: string;
  index: number;
}

/** 从一段文字里找出所有日期（2026-12-09 / 2026.12.09 / 2026年12月9日 / 20261209 / 26.12.09） */
function findDates(text: string): DateHit[] {
  const hits: DateHit[] = [];
  const used: Array<[number, number]> = [];
  const overlaps = (s: number, e: number) => used.some(([a, b]) => s < b && e > a);
  const push = (y: number, m: number, d: number, index: number, len: number) => {
    if (!isValidYMD(y, m, d) || overlaps(index, index + len)) return;
    used.push([index, index + len]);
    hits.push({ ymd: toYMD(y, m, d), index });
  };

  const full = /(20\d{2})\s*[-./年]\s*(\d{1,2})\s*[-./月]\s*(\d{1,2})\s*日?/g;
  let m: RegExpExecArray | null;
  while ((m = full.exec(text))) push(Number(m[1]), Number(m[2]), Number(m[3]), m.index, m[0].length);

  // 不用后行断言（iOS 16.4 以下的 JSCore 不支持），用前导字符分组代替
  const compact = /(^|\D)(20\d{2})(\d{2})(\d{2})(?!\d)/g;
  while ((m = compact.exec(text))) {
    const lead = m[1].length;
    push(Number(m[2]), Number(m[3]), Number(m[4]), m.index + lead, m[0].length - lead);
  }

  const short = /(^|[^\d.])(\d{2})[./-](\d{1,2})[./-](\d{1,2})(?![\d.])/g;
  while ((m = short.exec(text))) {
    const lead = m[1].length;
    push(2000 + Number(m[2]), Number(m[3]), Number(m[4]), m.index + lead, m[0].length - lead);
  }

  return hits.sort((a, b) => a.index - b.index);
}

const EXPIRE_HINT = /(有效期至|保质期至|到期|截止|失效|限用|EXP|BB|BBE|USE BY|BEST BEFORE)/i;
const PRODUCE_HINT = /(生产日期|生产|制造|MFG|MFD|PRD|PROD|DATE OF MANUFACTURE|灌装)/i;

/** 保质期：18个月 / 12 月 / 180天 / 2年 */
function findShelfLife(text: string): number | null {
  const m = /保质期\s*[:：]?\s*(\d{1,4})\s*(天|日|个月|月|年)/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  if (!n) return null;
  if (m[2] === '天' || m[2] === '日') return n;
  if (m[2] === '年') return n * 365;
  return n * 30;
}

export function parseDatesFromText(text: string, today: string): ParsedDates {
  const src = String(text || '');
  const hits = findDates(src);
  let expireDate: string | null = null;
  let produceDate: string | null = null;

  for (const hit of hits) {
    // 只看日期前面不超过 12 个字的上下文
    const before = src.slice(Math.max(0, hit.index - 12), hit.index);
    const lastExp = before.search(EXPIRE_HINT) >= 0;
    const lastPrd = before.search(PRODUCE_HINT) >= 0;
    if (lastExp && !expireDate) expireDate = hit.ymd;
    else if (lastPrd && !produceDate) produceDate = hit.ymd;
  }

  const shelfLifeDays = findShelfLife(src);

  // 没有关键字的日期：晚于今天的当到期日，早于等于今天的当生产日期
  for (const hit of hits) {
    if (hit.ymd === expireDate || hit.ymd === produceDate) continue;
    if (hit.ymd > today && !expireDate) expireDate = hit.ymd;
    else if (hit.ymd <= today && !produceDate) produceDate = hit.ymd;
  }

  if (!expireDate && produceDate && shelfLifeDays) {
    expireDate = addDays(produceDate, shelfLifeDays);
  }

  return { expireDate, produceDate, shelfLifeDays };
}

export interface QuickItem {
  name: string;
  quantity: number;
  unit: string;
}

const CN_NUM: Record<string, number> = {
  一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 半: 1,
};

const UNIT_RE =
  '(盒|瓶|袋|个|只|斤|包|罐|颗|根|把|块|条|份|打|箱|支|片|盘|串|桶|听|板|提|cm|kg|g|ml|L)';

function toNumber(raw: string): number {
  if (/^\d+$/.test(raw)) return Math.max(1, Math.min(99, Number(raw)));
  if (raw.length === 2 && raw[0] === '十') return 10 + (CN_NUM[raw[1]] || 0);
  if (raw.length === 2 && raw[1] === '十') return (CN_NUM[raw[0]] || 1) * 10;
  return CN_NUM[raw] || 1;
}

/**
 * 「牛奶2盒 鸡蛋一打，西兰花、3个苹果和香蕉」→
 * [{牛奶,2,盒},{鸡蛋,1,打},{西兰花,1,''},{苹果,3,个},{香蕉,1,''}]
 * 单位为空时由调用方按预设补上。
 */
export function parseQuickItems(text: string): QuickItem[] {
  const parts = String(text || '')
    .replace(/(还有|以及|再来|再买|买了)/g, ' ')
    .split(/[\s,，、;；。和及跟]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const out: QuickItem[] = [];
  const numRe = '(\\d+|[一两二三四五六七八九十半]{1,2})';
  const tail = new RegExp(`^(.+?)${numRe}${UNIT_RE}?$`);
  const head = new RegExp(`^${numRe}${UNIT_RE}?(.+)$`);

  for (const part of parts) {
    let name = part;
    let quantity = 1;
    let unit = '';
    const t = tail.exec(part);
    const h = head.exec(part);
    if (t && t[1] && (t[3] || /^\d+$/.test(t[2]))) {
      name = t[1];
      quantity = toNumber(t[2]);
      unit = t[3] || '';
    } else if (h && h[3] && (h[2] || /^\d+$/.test(h[1]))) {
      name = h[3];
      quantity = toNumber(h[1]);
      unit = h[2] || '';
    }
    name = name.replace(/^的/, '').trim().slice(0, 20);
    if (!name) continue;
    const existing = out.find((o) => o.name === name);
    if (existing) {
      existing.quantity += quantity;
    } else {
      out.push({ name, quantity, unit });
    }
  }
  return out.slice(0, 20);
}
