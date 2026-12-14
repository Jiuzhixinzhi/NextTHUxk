// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 课表预览时间轴布局（纯函数：重叠分道 + 轴伸缩）
// ═══════════════════════════════════════════════════════════════
import type { Course, ManualEvent } from './types';
import { DAY_NAMES, PV_AXIS_BEGIN, PV_AXIS_END, PV_PX_PER_MIN, displayTimeText, hm, originOf, pvToMin, spansOf, SLOT_NAMES } from './time';

export interface PreviewBlock {
  key: string;
  day: number;
  begin: number;
  end: number;
  lane: number;
  lanes: number;
  label: string;
  teacher: string;
  when: string;
  color: string;
  probLabel: string;
  bg: string;
  origin: string;
  manual: boolean;
  /** 学分（块内小字 `4cr · 1(教师)` 用） */
  credits: number;
  /** 周次原文（全周 / 1-16周 / 1-8周 / 单双周…原样保留；缺失为空串，块内不显） */
  week: string;
  /** 占用块专属：同日与任一课程块时间相交 → 渲染为全宽覆盖层（不拦截课程交互） */
  overlap?: boolean;
  id?: number;
  code?: string;
  seq?: string;
  title: string;
}

export interface UndetItem {
  label: string;
  code: string;
  seq: string;
  credits: number;
  manual: boolean;
  id?: number;
}

export interface PreviewLayout {
  A0: number;
  A1: number;
  H: number;
  blocks: PreviewBlock[];
  undet: UndetItem[];
  hasClock: boolean;
}

interface RawBlock {
  key: string;
  day: number;
  begin: number;
  end: number;
  label: string;
  teacher: string;
  when: string;
  color: string;
  probLabel: string;
  bg: string;
  manual: boolean;
  credits: number;
  week: string;
  overlap?: boolean;
  id?: number;
  code?: string;
  seq?: string;
  origin: string;
}

/** 可见天列表（保留原始 day 号 1..7）：隐藏周末只摘掉对应列，
 *  周一至周五顺序不变、轴列也不动（组件按此列表渲染列头与列体）。 */
export function visibleDaysOf(hideSat: boolean, hideSun: boolean): number[] {
  const out: number[] = [];
  for (let d = 1; d <= 7; d++) {
    if ((d === 6 && hideSat) || (d === 7 && hideSun)) continue;
    out.push(d);
  }
  return out;
}

export interface PreviewLayoutOpts {
  /** 参与轴范围计算的可见天（缺省 = 全部 1..7，老行为）。
   *  被隐藏天的块仍在 blocks 里（组件按天过滤画列），只是不再决定 A0/A1。 */
  visibleDays?: number[];
}

function pvColor(name: string): string {
  let h = 0;
  const s = String(name || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return ['#6d7ff0', '#3d8bfd', '#1fa487', '#e07a4f', '#b463d6', '#2f9edb', '#c9971f', '#4caf6e', '#d45c8a', '#7a63e8'][h % 10] || '#6d7ff0';
}

export function layoutPreview(
  rows: (Course | ManualEvent)[],
  metaOf: (c: Course | ManualEvent) => { color: string; probLabel: string; bg: string },
  opts?: PreviewLayoutOpts,
): PreviewLayout {
  const raw: RawBlock[] = [];
  const undet: UndetItem[] = [];
  rows.forEach(c => {
    const meta = metaOf(c);
    const teacher = (c as Course).teacher;
    const lbl = teacher ? c.name + '(' + teacher + ')' : c.name;
    const mk = (day: number, begin: number, end: number, tag: string, when: string, week: string): RawBlock => ({
      key: (c.code || 'm') + '_' + (c.seq || '0') + '_' + day + '_' + tag,
      day,
      begin,
      end,
      label: c.name,
      teacher: teacher || '',
      when,
      color: meta.color,
      probLabel: meta.probLabel,
      bg: meta.bg,
      manual: (c as ManualEvent).manual === true,
      credits: c.credits || 0,
      week: String(week || '').trim(),
      id: (c as ManualEvent).id,
      code: c.code,
      seq: c.seq || '0',
      origin: originOf(String(c.code || '')),
    });
    const spans = spansOf(c);
    // 同大节多周段（如 1-2(1-9周),1-2(10-16周)）会生成同 key 同起止的重复块——
    // 按键聚合（when 文本并集），杜绝 each_key_duplicate。
    // key 含 day 与 tag：跨日/同日不同钟点段必须各自成块（laneOf 也按此 key）
    const merged = new Map<string, RawBlock>();
    for (const s of spans) {
      const sc = SLOT_NAMES.indexOf(s.when) + 1;
      // 钟点 span（外校课/无大节）indexOf = -1：用 when 做 tag，保证同日多段互异
      const tag = sc > 0 ? String(sc) : s.when;
      const b = mk(s.dayN, s.begin, s.end, tag, s.dayN + '-' + s.when + (s.week ? '(' + s.week + ')' : ''), s.week);
      const k = b.key + '_' + b.begin + '_' + b.end;
      const ex = merged.get(k);
      if (ex) {
        if (!ex.when.includes(b.when)) ex.when = ex.when + ',' + b.when;
        if (b.week && !ex.week) ex.week = b.week;
        else if (b.week && !ex.week.includes(b.week)) ex.week = ex.week + ',' + b.week;
      } else {
        merged.set(k, b);
      }
    }
    for (const b of merged.values()) raw.push(b);
    if (!spans.length) {
      undet.push({ label: lbl, code: c.code, seq: c.seq || '0', credits: c.credits || 0, manual: (c as ManualEvent).manual === true, id: (c as ManualEvent).id });
    }
  });
  // 同日重叠分道（簇制）：课程与占用各自聚类——占用不挤占课程分道（重叠时渲染为全宽覆盖层）
  const laneOf = new Map<string, { lane: number; lanes: number }>();
  const clusterOf = (list: RawBlock[]): void => {
    list.sort((a, b) => a.begin - b.begin || a.end - b.end);
    let cluster: RawBlock[] = [];
    let clusterEnd = -1;
    const flush = () => {
      const ends: number[] = [];
      for (const b of cluster) {
        let lane = ends.findIndex(le => le <= b.begin);
        if (lane === -1) {
          lane = ends.length;
          ends.push(b.end);
        } else ends[lane] = b.end;
        laneOf.set(b.key, { lane, lanes: ends.length });
      }
      // 二次遍历统一簇内 lanes：首块分配时 ends.length 尚未收满（v2 render.js 同款，重构时曾丢失）
      for (const b of cluster) {
        const e = laneOf.get(b.key);
        if (e) laneOf.set(b.key, { lane: e.lane, lanes: ends.length });
      }
      cluster = [];
      clusterEnd = -1;
    };
    for (const b of list) {
      if (cluster.length && b.begin >= clusterEnd) flush();
      cluster.push(b);
      clusterEnd = Math.max(clusterEnd, b.end);
    }
    flush();
  };
  for (let day = 1; day <= 7; day++) {
    const list = raw.filter(b => b.day === day);
    clusterOf(list.filter(b => !b.manual));
    clusterOf(list.filter(b => b.manual));
  }
  // 占用 × 课程 同日时间相交 → 覆盖层标记（begin/end 分钟相交即开区间判定）
  for (const b of raw) {
    if (b.manual) b.overlap = raw.some(o => !o.manual && o.day === b.day && o.begin < b.end && b.begin < o.end);
  }
  const PX = PV_PX_PER_MIN;
  // 轴范围只按「可见天」的块伸缩：被隐藏周末的早/晚课不得把轴撑高/压低。
  // 初值即默认轴（PV_AXIS_BEGIN/PV_AXIS_END）——全天无可见块（全部隐藏/空表）时
  // 自然回落到默认轴，与旧行为一致。分道/覆盖层仍按全部块计算（见上），
  // 「时间未定」列表（undet）也不受可见天影响：隐藏只是不画列，不是忽略数据。
  const visible = opts?.visibleDays ? new Set(opts.visibleDays) : null;
  let A0 = PV_AXIS_BEGIN;
  let A1 = PV_AXIS_END;
  for (const b of raw) {
    if (visible && !visible.has(b.day)) continue;
    A0 = Math.min(A0, b.begin);
    A1 = Math.max(A1, b.end);
  }
  A0 = Math.floor(A0 / 30) * 30;
  A1 = Math.ceil(A1 / 30) * 30;
  const H = Math.round((A1 - A0) * PX);
  const blocks: PreviewBlock[] = raw.map(b => {
    const ln = laneOf.get(b.key) || { lane: 0, lanes: 1 };
    const bc = b.color || pvColor(b.label);
    return {
      ...b,
      lane: ln.lane,
      lanes: ln.lanes,
      color: bc,
      // 块内不再画钟点行（方案 A2）：完整钟点只进 title，hover 可见
      title: [
        b.label,
        b.teacher,
        !b.manual && b.seq && b.seq !== '0' ? '课序' + String(parseInt(b.seq, 10) || 0) : '',
        hm(b.begin) + '-' + hm(b.end),
        b.when ? displayTimeText(b.when) : '',
      ].filter(Boolean).join(' · '),
    };
  });
  return { A0, A1, H, blocks, undet, hasClock: raw.length > 0 };
}

/** 被隐藏某天的内容摘要（课程按去重课号计「门」，自定义占用计「项」） */
export interface HiddenDayContent {
  /** 1..7（本功能只用 6 周六 / 7 周日） */
  day: number;
  /** 去重课程号数：同一门课当天多个时段仍算 1 门 */
  courses: number;
  /** 自定义占用段数（不称「门」） */
  manual: number;
  /** 逐条展示文本（`课名 09:50–11:25`，按开始时间排序） */
  items: string[];
}

/** 提示行/控件计数最多列几项，超出写「等 N 项」 */
const HIDDEN_HINT_MAX = 3;

/** 某天在课表里的内容（隐藏与否都算——控件上的 `(N)` 与提示行同源一份计数） */
export function hiddenDayContent(blocks: PreviewBlock[], day: number): HiddenDayContent {
  const mine = blocks.filter((b) => b.day === day).slice().sort((a, b) => a.begin - b.begin || a.end - b.end);
  const codes = new Set<string>();
  let manual = 0;
  for (const b of mine) {
    // 缺课号的历史草稿行按课名归并：宁少算一门，也不把同一门课数成两门
    if (b.manual) manual++;
    else codes.add(b.code || b.label);
  }
  return {
    day,
    courses: codes.size,
    manual,
    items: mine.map((b) => b.label + ' ' + hm(b.begin) + '–' + hm(b.end)),
  };
}

export interface WeekendHiddenSummary {
  sat: HiddenDayContent;
  sun: HiddenDayContent;
  /** 摘要下方提示行文本；无「被隐藏且确有内容」的日子 → 空串（组件不渲染这一行） */
  hint: string;
}

/** 控件上的 `(N)`：当天有课程时 = 去重课号数（「门」）；无课程但有自定义占用时 = 占用项数。
 *  占用不并入「门」（决策稿 B2：自定义占用不称作门）；两者皆空 → 0，控件上不显示数字。 */
export function hiddenDayBadge(c: HiddenDayContent): number {
  return c.courses > 0 ? c.courses : c.manual;
}

/** 一天的开头：`周六 1 门已隐藏：` / `周日 2 项已隐藏：` / 两类都有 `周六 1 门 + 1 项已隐藏：`
 *  （自定义占用不称作「门」） */
function hiddenDayHead(c: HiddenDayContent): string {
  const name = DAY_NAMES[c.day - 1] || '周' + c.day;
  const num = c.courses > 0 && c.manual > 0 ? c.courses + ' 门 + ' + c.manual + ' 项' : c.courses > 0 ? c.courses + ' 门' : c.manual + ' 项';
  return name + ' ' + num + '已隐藏：';
}

/** 单天提示文本：只列前 3 项，超出补「等 N 项」（N = 该天条目总数） */
function hiddenDayText(c: HiddenDayContent): string {
  const shown = c.items.slice(0, HIDDEN_HINT_MAX);
  const tail = c.items.length > HIDDEN_HINT_MAX ? ' 等 ' + c.items.length + ' 项' : '';
  return hiddenDayHead(c) + shown.join('、') + tail;
}

/** 隐藏周末摘要：两天计数（控件 `(N)`）+ 提示行文本。
 *  提示行当且仅当「被隐藏的那天确有内容」时非空；两天都有则用 ` · ` 连接。 */
export function weekendHiddenSummary(blocks: PreviewBlock[], hideSat: boolean, hideSun: boolean): WeekendHiddenSummary {
  const sat = hiddenDayContent(blocks, 6);
  const sun = hiddenDayContent(blocks, 7);
  const parts: string[] = [];
  if (hideSat && sat.items.length) parts.push(hiddenDayText(sat));
  if (hideSun && sun.items.length) parts.push(hiddenDayText(sun));
  return { sat, sun, hint: parts.join(' · ') };
}

/** 时间轴刻度（整点驱动；标签与背景网格线同源，杜绝两套节奏错位） */
export interface AxisTick {
  /** 刻度线 y（day body 内绝对定位；= round((at - A0) × PV_PX_PER_MIN)） */
  top: number;
  /** 标签 top：贴线但不压线（top - 6），首项钳到 ≥2 防被切一半 */
  labelTop: number;
  label: string;
  /** 刻度分钟数（自午夜；each 的稳定 key） */
  at: number;
}

/**
 * 整点刻度：从 ceil(A0/60)×60 起每 60 分钟一条到 A1。
 * 不再从 A0 起算——A0 可能是 30 分对齐（如 07:30），那样标签会落在半小时上、
 * 与 08:00 整的网格节拍错位。
 */
export function axisHours(A0: number, A1: number): AxisTick[] {
  const out: AxisTick[] = [];
  for (let m = Math.ceil(A0 / 60) * 60; m <= A1; m += 60) {
    const top = Math.round((m - A0) * PV_PX_PER_MIN);
    out.push({ top, labelTop: Math.max(2, top - 6), label: hm(m), at: m });
  }
  return out;
}

export const dayNames = DAY_NAMES;
export { pvToMin };
