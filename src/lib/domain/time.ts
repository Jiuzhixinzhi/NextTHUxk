// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 时间解析与课表几何（纯函数，无 DOM/无存储）
// ═══════════════════════════════════════════════════════════════
import type { Course, Flag } from './types';
import { isSportsCourse } from './flags';

export interface Slot {
  day: string; // 周一…周日
  slot: string; // 1-2节 … 11-12节
  week: string; // 全周 / N-M周 / 单周…
}

export interface ClockRange {
  day: number; // 1-7
  begin: number; // 分钟
  end: number; // 分钟
  tag: string;
}

export const DAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
export const SLOT_NAMES = ['1-2节', '3-4节', '5-6节', '7-8节', '9-10节', '11-12节'];

// 大节显示名（用户决策：显示统一用大节序号，比小节号通用）；SLOT_NAMES 仍是内部身份，勿动
export const BIG_SLOT_NAMES = ['1大节', '2大节', '3大节', '4大节', '5大节', '6大节'];

/** 节次显示名：内部大节名 → 「N大节」；钟点串/外校课等非大节文本原样直通 */
export function slotDisplayName(slot: string): string {
  const i = SLOT_NAMES.indexOf(slot);
  return i >= 0 ? BIG_SLOT_NAMES[i]! : slot;
}

/** 嵌入节次名的文本替换（课表 tooltip `4-11-12节(1-8周)` → `4-6大节(1-8周)`，钟点串不受影响） */
export function displayTimeText(s: string): string {
  let out = s;
  for (let i = 0; i < SLOT_NAMES.length; i++) out = out.split(SLOT_NAMES[i]!).join(BIG_SLOT_NAMES[i]!);
  return out;
}

/** 课表块是否需标注周次：空 / 全周 / 1-16周 为默认，不标；1-8周、单双周等须标 */
export function needsWeekLabel(week: string | undefined | null): boolean {
  const w = String(week || '').trim();
  return !!w && w !== '全周' && w.replace(/周$/, '') !== '1-16';
}

// 大节→钟点映射（清华 1-14 节标准时段）；预览轴随块伸缩（30 分钟对齐）
const PV_BEGIN = ['', '08:00', '08:50', '09:50', '10:40', '11:30', '13:30', '14:20', '15:20', '16:10', '17:05', '17:55', '19:20', '20:10', '21:00'];
const PV_END = ['', '08:45', '09:35', '10:35', '11:25', '12:15', '14:15', '15:05', '16:05', '16:55', '17:50', '18:40', '20:05', '20:55', '21:45'];

export const pvToMin = (hm: string): number => {
  const p = String(hm).split(':');
  return Number(p[0]) * 60 + Number(p[1] || 0);
};

export const SLOT_RANGE: number[][] = [
  [pvToMin(PV_BEGIN[1]!), pvToMin(PV_END[2]!)],
  [pvToMin(PV_BEGIN[3]!), pvToMin(PV_END[5]!)],
  [pvToMin(PV_BEGIN[6]!), pvToMin(PV_END[7]!)],
  [pvToMin(PV_BEGIN[8]!), pvToMin(PV_END[9]!)],
  [pvToMin(PV_BEGIN[10]!), pvToMin(PV_END[11]!)],
  [pvToMin(PV_BEGIN[12]!), pvToMin(PV_END[14]!)],
];

export const PV_PX_PER_MIN = 0.72;
export const PV_AXIS_BEGIN = 8 * 60;
export const PV_AXIS_END = pvToMin(PV_END[14]!);

const slotCache = new Map<string, Slot[]>();

// ─── 周段同类项合并（同 day+大节 拆多周段，如 4-6(1-7周),4-6(8周) → 4-6(1-8周)）───
/** 周串 → 周号集合；无法数值化（全周/单周/双周/杂文本）返回 null */
function weekNumsOf(w: string): Set<number> | null {
  const s = w.replace(/\s/g, '');
  if (!s || s === '全周' || s === '单周' || s === '双周') return null;
  const out = new Set<number>();
  for (const part of s.split(/[,，、]/)) {
    const m = /^(\d+)(?:-(\d+))?周?$/.exec(part);
    if (!m) return null;
    const a = parseInt(m[1]!);
    const b = m[2] ? parseInt(m[2]!) : a;
    if (a < 1 || b < a || b > 25) return null;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return out.size ? out : null;
}

/** 周号集合 → 连续段压缩标签（1-8周 / 1-7周,9周） */
function weekLabelOf(nums: number[]): string {
  const sorted = [...nums].sort((x, y) => x - y);
  const runs: string[] = [];
  let a = sorted[0]!;
  let p = a;
  for (let i = 1; i <= sorted.length; i++) {
    const n = sorted[i];
    if (n === undefined || n !== p + 1) {
      runs.push(a === p ? a + '周' : a + '-' + p + '周');
      a = n!;
      p = n!;
    } else p = n;
  }
  return runs.filter(Boolean).join(',');
}

/** 合并两个周段标签（同类项并集；数值化失败回落为文本拼接） */
function mergeWeek(a: string, b: string): string {
  const A = weekNumsOf(a);
  const B = weekNumsOf(b);
  if (A && B) return weekLabelOf([...A, ...B]);
  return a === b ? a : a + ',' + b;
}

// ─── 周次占用（冲突判据用：1-8 周与 9-16 周本是互斥时段）───────────
/** 周次占用：具体周号集合 | 'all'（全周/无周信息）| 'unknown'（无法数值化 → 保守判重叠） */
export type WeekOcc = Set<number> | 'all' | 'unknown';

/** 单周 = 奇数周集，双周 = 偶数周集（1-25 足够覆盖任何学期周数，交集运算不受上界影响） */
function parityWeeks(odd: boolean): Set<number> {
  const out = new Set<number>();
  for (let i = 1; i <= 25; i++) if (i % 2 === (odd ? 1 : 0)) out.add(i);
  return out;
}

/** 周串 → 周次占用（分段并集；任一段不可数值化即 unknown，宁多报不漏报） */
export function weeksOf(week: string | undefined | null): WeekOcc {
  const s = String(week || '').replace(/\s/g, '');
  if (!s || s === '全周') return 'all';
  const out = new Set<number>();
  for (const part of s.split(/[,，、·]/)) {
    if (!part) continue;
    if (part === '全周') return 'all';
    if (part === '单周') {
      for (const n of parityWeeks(true)) out.add(n);
      continue;
    }
    if (part === '双周') {
      for (const n of parityWeeks(false)) out.add(n);
      continue;
    }
    const m = /^(\d+)(?:-(\d+))?周?$/.exec(part);
    if (!m) return 'unknown';
    const a = parseInt(m[1]!);
    const b = m[2] ? parseInt(m[2]!) : a;
    if (a < 1 || b < a || b > 25) return 'unknown';
    for (let i = a; i <= b; i++) out.add(i);
  }
  return out.size ? out : 'unknown';
}

/** 两段周次占用是否相交（all/unknown 一律判相交：缺信息时不漏报冲突） */
export function weeksOverlap(a: WeekOcc, b: WeekOcc): boolean {
  if (a === 'all' || b === 'all' || a === 'unknown' || b === 'unknown') return true;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const n of small) if (big.has(n)) return true;
  return false;
}

/** 时间串解析 + 同类项合并（缓存：全校时间串种类有限）。
 *  返回数组副本——缓存数组是共享引用，调用方变异不得污染后续解析（B3 顺带加固）。 */
export function parseTimeSlots(timeStr: string | undefined | null): Slot[] {
  if (!timeStr) return [];
  const hit = slotCache.get(timeStr);
  if (hit) return hit.slice();
  const slots: Slot[] = [];
  const re = /(\d+)\s*[-–—]\s*(\d+)\s*\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(timeStr)) !== null) {
    const dayNum = parseInt(m[1]!);
    const dajie = parseInt(m[2]!);
    if (dayNum >= 1 && dayNum <= 7 && dajie >= 1 && dajie <= 6) {
      slots.push({ day: DAY_NAMES[dayNum - 1]!, slot: SLOT_NAMES[dajie - 1]!, week: (m[3] || '').trim() || '全周' });
    }
  }
  // 历史 Bug：拆周段（4-6(1-7周),4-6(8周)）生成重复区间 → 课程被误判「与自己冲突」
  const merged = new Map<string, Slot>();
  for (const s of slots) {
    const k = s.day + '|' + s.slot;
    const ex = merged.get(k);
    merged.set(k, ex ? { ...ex, week: mergeWeek(ex.week, s.week) } : s);
  }
  const out = [...merged.values()];
  slotCache.set(timeStr, out);
  return out.slice();
}

// ── 外校课（北大/北外）时间与来源（OneTHU Courses.tsx 移植）──
/** 外校钟点解析 v2（北大/北外官方时间描述全格式实证）：
 *  支持周X/星期X、复合日「周二、四」「星期二/星期日」、多段「、;；」分隔、
 *  破折号—–-通吃、全角括号、课级/段级「单周」「双周」、周段「(1-16周)」。 */
export function clockRangesOf(note: string | undefined | null, time: string | undefined | null): ClockRange[] {
  const raw = (note || '') + ' ' + (time || '');
  if (!raw.trim()) return [];
  const s = raw
    .replace(/星期/g, '周')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/[—–]/g, '-')
    .replace(/；/g, ';')
    .replace(/[{}]/g, '(')
    .replace(/」/g, ')');
  const dayChar = '一二三四五六日天';
  const dayIdx: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
  const parityOf = (t: string) => (/单周/.test(t) ? '单周' : /双周/.test(t) ? '双周' : '');
  const out: ClockRange[] = [];
  let globalParity = '';
  for (const seg of s.split(';')) {
    const re = /((?:周?[一二三四五六日天][、/,]?)+)\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/g;
    let m: RegExpExecArray | null;
    let segHit = false;
    while ((m = re.exec(seg)) !== null) {
      const days = [...m[1]!].filter(ch => dayChar.includes(ch)).map(ch => dayIdx[ch]!);
      const begin = Number(m[2]) * 60 + Number(m[3]);
      const end = Number(m[4]) * 60 + Number(m[5]);
      const after = seg.slice(m.index + m[0].length, m.index + m[0].length + 12);
      const wk = /\((\d+-\d+周?)\)/.exec(after)?.[1] ?? '';
      const parity = parityOf(seg.slice(m.index));
      for (const day of days) {
        if (day >= 1 && end > begin) {
          const bits = [parity, wk].filter(Boolean);
          out.push({ day, begin, end, tag: bits.join('·') });
          segHit = true;
        }
      }
    }
    if (!segHit) {
      const p = parityOf(seg);
      if (p) globalParity = p;
    }
  }
  if (globalParity)
    for (const r of out) {
      if (!r.tag.includes('周') || /\d+-\d+/.test(r.tag)) {
        r.tag = [globalParity, ...r.tag.split('·').filter(t => !/^(单周|双周)$/.test(t))].filter(Boolean).join('·');
      }
    }
  return out;
}

/** 外校课来源标注：PK=北大本科、GPK=北大研究生、BW=北外 */
export function originOf(code: string): string {
  code = String(code || '');
  return code.startsWith('GPK') ? '北大研' : code.startsWith('PK') ? '北大' : code.startsWith('BW') ? '北外' : '';
}

export const ORIGIN_COLORS: Record<string, string> = { 北大: '#c0392b', 北大研: '#c0392b', 北外: '#1f4e79' };

const PV_PALETTE = ['#6d7ff0', '#3d8bfd', '#1fa487', '#e07a4f', '#b463d6', '#2f9edb', '#c9971f', '#4caf6e', '#d45c8a', '#7a63e8'];

/** 课块配色（无概率色时按课名稳定取色） */
export function pvColorOf(name: string): string {
  let h = 0;
  const s = String(name || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return PV_PALETTE[h % PV_PALETTE.length] || '#6d7ff0';
}

export const hm = (m: number) =>
  String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

/** 时段占用（冲突判据 + 课表布局共用；week 供显示、occ 供周次相交判定） */
export interface TimeSpan {
  dayN: number;
  begin: number;
  end: number;
  when: string;
  week: string;
  occ: WeekOcc;
}

// ─── 大节结束时间（学分启发式：第二大节 / 第六大节）─────────────
// 清华第二大节含 3 个小节（3/4/5 节，09:50–12:15）、第六大节含 3 个小节（12/13/14 节，
// 19:20–21:45）。常见课程 2cr 只占 2 个小节（4cr 多为 2+2），故 2/4 学分在两处收短：
//   第二大节 → 11:25（第 4 小节末，PV_END[4]）、第六大节 → 20:55（第 13 小节末，PV_END[13]）。
// 例外：1cr 体育课实际也排 2 个小节（如体育(1)），视作 2cr 同样收短；NOT_SPORTS_NAME
//   （航空体育/书院专项体育/体育概论等）与非体育 1cr 不适用。
// 3/5 学分保持长区间：5cr 是 2+3，「本段究竟是 2 还是 3 小节」无法从学分判定。
// 学分未知（undefined / 0 / ≥6）同样保持长区间——保守选择，避免把「学分未知」
// 当成「只有 2 小节」而漏报冲突。begin 与 when（大节名）一律不变，显示逻辑不受影响。
const CREDIT_SHORT_END: Record<number, number> = {
  2: pvToMin(PV_END[4]!), // 11:25
  6: pvToMin(PV_END[13]!), // 20:55
};

/** 大节号(1-6) × 是否按 2 小节排 → 该大节结束分钟；仅 2/6 大节的 2 小节课程收短，其余走 SLOT_RANGE 长区间 */
function slotEndOf(bigSlot: number, twoPeriod: boolean): number {
  const r = SLOT_RANGE[bigSlot - 1];
  const longEnd = r ? r[1]! : 0;
  if (!twoPeriod) return longEnd;
  return CREDIT_SHORT_END[bigSlot] ?? longEnd;
}

/** 大节/钟点 → 时段占用（semantics 与旧 detectConflicts 一致）
 *  本校课走「大节」解析；无大节（外校课）时兜底解析选课文字说明里的真实钟点，
 *  使外校课与自定义占用一样真正参与冲突检测与课表预览。
 *  大节结束时间按学分启发式（见 slotEndOf；1cr 体育视作 2cr）。 */
export function spansOf(
  c: {
    time?: string;
    note?: string;
    xkTextNote?: string;
    manual?: boolean;
    day?: number;
    begin?: string;
    end?: string;
    week?: string;
    credits?: number;
    name?: string;
    attr?: string;
    typeLabel?: string;
    typeCode?: string;
    department?: string;
    /** 入稿类型（DraftCourse 恒有）：草稿快照没有 attr/typeLabel，1cr 体育靠它兜底 */
    baseFlag?: Flag;
  },
  pvToMinFn = pvToMin,
): TimeSpan[] {
  const out: TimeSpan[] = [];
  if (c.manual && c.begin && c.end && Number(c.day) >= 1 && pvToMinFn(c.begin) < pvToMinFn(c.end)) {
    const week = c.week || '';
    out.push({ dayN: Number(c.day), begin: pvToMinFn(c.begin), end: pvToMinFn(c.end), when: c.begin + '-' + c.end, week, occ: weeksOf(week) });
    return out;
  }
  // 2/4 学分按 2 小节排；1cr 体育课同样 2 小节（1cr 非体育/非体育名保持长区间）。
  // 草稿快照无 attr/typeLabel，baseFlag='ty' 兜底：活跃草稿预览的课块也收短（不走 isSportsCourse）。
  const twoPeriod = c.credits === 2 || c.credits === 4 || (c.credits === 1 && (isSportsCourse(c as Course) || c.baseFlag === 'ty'));
  for (const { day, slot, week } of parseTimeSlots(c.time || '')) {
    const d = DAY_NAMES.indexOf(day) + 1;
    const s = SLOT_NAMES.indexOf(slot) + 1;
    const r = SLOT_RANGE[s - 1];
    if (d && r) out.push({ dayN: d, begin: r[0]!, end: slotEndOf(s, twoPeriod), when: slot, week, occ: weeksOf(week) });
  }
  if (!out.length) {
    for (const { day, begin, end, tag } of clockRangesOf(c.note || c.xkTextNote || '', c.time || '')) {
      out.push({ dayN: day, begin, end, when: hm(begin) + '-' + hm(end), week: tag, occ: weeksOf(tag) });
    }
  }
  return out;
}
