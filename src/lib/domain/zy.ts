// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 志愿号分配（纯计算核：server 权威 > confirmed 缓存 > 一级课表）
// B3 自 stores/session.resolveCourseZy 抽出；IO（弹窗/持久化/levelTable 拉取）
// 由调用方注入，本模块不 import svelte、不碰 DOM。
// 优先志愿（2026-12-13）：教务已选/候补表的志愿格直接写「优先志愿」，该文本即
// 「我在优先档」的权威声明——zy 恒 0、不进 missingZy、不参与 1/2/3 猜测，
// 也不再需要「我符合优先」开关去猜（见 parseZyCellText / assignZy）。
// ═══════════════════════════════════════════════════════════════
import type { Course } from './types';
import { keyOf } from '../core/utils';

/** 一级课表行（课程类型源；session.levelMap / fetchLevelTable 同构） */
export interface LevelInfo {
  typeCode: string;
  typeLabel: string;
  attr: string;
}

export interface ZyCacheEntry {
  zy: number;
  typeCode: string;
  typeLabel: string;
  confirmed: boolean;
  /** 优先志愿（zy 恒 0）：旧缓存无此字段 → 按普通志愿处理（防御读） */
  pri?: boolean;
}
export type ZyCacheMap = Record<string, ZyCacheEntry>;

export interface ZyAssignResult {
  /** 仍未取得志愿号的已选行（排队阶段默认第三志愿；浏览阶段可弹窗询问） */
  missingZy: Course[];
  /** 缓存是否有新写入（调用方据此决定是否落盘） */
  cacheUpdated: boolean;
}

// ─── 志愿格文案解析（纯函数；records 已选表/候补表共用，可 vitest 直测）───

/** 教务志愿格文案（去全部空白后整格比较）→ 志愿信号：
 *  - `第[一二三1-3]志愿` → 数值档；
 *  - `优先志愿` / `优先` → 优先档（zy 恒 0）；
 *  - 其余（含备注/说明里出现的「优先」）→ null：不认识就不猜，调用方只读诊断。 */
export function parseZyCellText(text: string | null | undefined): { zy: number; zyPri: boolean } | null {
  const t = String(text ?? '').replace(/\s+/g, '');
  if (!t) return null;
  if (t === '优先志愿' || t === '优先') return { zy: 0, zyPri: true };
  const m = t.match(/^第([一二三1-3])志愿$/);
  if (!m) return null;
  const digit = m[1]!;
  const n = ({ 一: 1, 二: 2, 三: 3 } as Record<string, number>)[digit] ?? parseInt(digit, 10);
  return Number.isFinite(n) && n > 0 ? { zy: n, zyPri: false } : null;
}

export interface ZyCellHit {
  zy: number;
  zyPri: boolean;
  index: number;
  text: string;
}

/** 逐格扫描一行找志愿格：列序变更史（2026-2027-1 课号独立成列、cell(2) 变学分位）
 *  使固定列不可靠；优先档还可能落在别的列。只认整格命中——备注列里的「优先」不算。 */
export function scanZyCells(cells: readonly (string | undefined | null)[]): ZyCellHit | null {
  for (let i = 0; i < cells.length; i++) {
    const raw = String(cells[i] ?? '').replace(/\s+/g, ' ').trim();
    const hit = parseZyCellText(raw);
    if (hit) return { ...hit, index: i, text: raw };
  }
  return null;
}

/** 未识别的志愿格文案（含「志愿」但解析不出档位）：供调用方只读诊断打印（每串一次） */
export function unrecognizedZyCellTexts(cells: readonly (string | undefined | null)[]): string[] {
  const out: string[] = [];
  for (const c of cells) {
    const raw = String(c ?? '').replace(/\s+/g, ' ').trim();
    if (!raw || !raw.includes('志愿') || parseZyCellText(raw)) continue;
    out.push(raw);
  }
  return out;
}

// ─── 分配核 ───────────────────────────────────────────────────

/** 已选行志愿号分配：server 行带 zy → 权威写缓存（confirmed）；优先档行 → zyPri/zy=0
 *  同样权威（不进 missingZy）；否则 confirmed 缓存复用；再否则查一级课表（惰性取一次）
 *  补类型，行进 missingZy。非已选行清 zy/zyPri/类型（未入 selMap 的池行不保留志愿号）。
 *  键全部走 keyOf 归一（历史 Bug：原始课序拼键查归一后的 levelMap，
 *  前导零课班丢 typeCode/typeLabel）。 */
export async function assignZy(
  courses: Course[],
  selMap: Record<string, Course>,
  cache: ZyCacheMap,
  getLevelMap: () => Promise<Record<string, LevelInfo>>,
): Promise<ZyAssignResult> {
  let cacheUpdated = false;
  const missingZy: Course[] = [];
  let levelMap: Record<string, LevelInfo> | null = null;
  /** 缓存写入：内容一致不落盘（优先档行每轮启动都会走到，免得白写一次 storage） */
  const putCache = (key: string, entry: ZyCacheEntry): void => {
    const old = cache[key];
    if (old && old.zy === entry.zy && old.typeCode === entry.typeCode && old.typeLabel === entry.typeLabel && old.confirmed === entry.confirmed && !!old.pri === !!entry.pri) return;
    cache[key] = entry;
    cacheUpdated = true;
  };
  for (const c of courses) {
    const key = keyOf(c.code, c.seq);
    const s = selMap[key];
    c.selected = !!s;
    if (s) {
      if (s.zyPri) {
        // 上游已声明优先档（志愿格「优先志愿」）：zy 恒 0，不猜 1/2/3、不进 missingZy
        c.zyPri = true;
        c.zy = 0;
        c.typeCode = s.typeCode || '';
        c.typeLabel = s.typeLabel || '';
        putCache(key, { zy: 0, typeCode: c.typeCode, typeLabel: c.typeLabel, confirmed: true, pri: true });
        continue;
      }
      if (s.zy && s.zy > 0) {
        c.zy = s.zy;
        c.zyPri = undefined;
        c.typeCode = s.typeCode || '';
        c.typeLabel = s.typeLabel || '';
        putCache(key, { zy: s.zy, typeCode: c.typeCode, typeLabel: c.typeLabel, confirmed: true });
        continue;
      }
      const cached = cache[key];
      if (cached && cached.confirmed && (cached.pri || cached.zy > 0)) {
        // 缓存往返：优先档缓存回来仍是优先档（zy=0），不得被当成缺号再弹窗
        c.zyPri = cached.pri || undefined;
        c.zy = cached.pri ? 0 : cached.zy;
        c.typeCode = cached.typeCode;
        c.typeLabel = cached.typeLabel;
        continue;
      }
      if (!levelMap) levelMap = await getLevelMap();
      const lt = levelMap[key];
      if (lt) {
        c.typeCode = lt.typeCode;
        c.typeLabel = lt.typeLabel;
      } else {
        c.typeCode = s.typeCode || '';
        c.typeLabel = s.typeLabel || '';
      }
      c.zy = cached && cached.zy > 0 ? cached.zy : 0;
      c.zyPri = undefined;
      missingZy.push(c);
    } else {
      c.zy = 0;
      c.zyPri = undefined;
      c.typeCode = '';
      c.typeLabel = '';
    }
  }
  return { missingZy, cacheUpdated };
}

/** 排队阶段缺号默认第三志愿（不弹窗；confirmed:false——教务正式数据到货可覆盖）。
 *  优先档行无志愿号，跳过（绝不被兜底成 3 志愿）。 */
export function applyZyDefaults(missing: Course[], cache: ZyCacheMap): boolean {
  let updated = false;
  missing.forEach(c => {
    if (c.zyPri) return;
    c.zy = 3;
    cache[keyOf(c.code, c.seq)] = { zy: 3, typeCode: c.typeCode || '', typeLabel: c.typeLabel || '', confirmed: false };
    updated = true;
  });
  return updated;
}

/** 弹窗「优先志愿」选项的哨兵值：resolveZyModal 的 values 里出现即落 zyPri（而非 1/2/3） */
export const ZY_PRI = -1;

/** 弹窗手填志愿号落位——v2 语义恢复：手填即 confirmed:true 持久，
 *  跨会话/跨刷新不再重复询问（v3 曾标 confirmed:false 且缓存不水合，弹窗链路整体断裂）。
 *  优先档行的既有标记不被数值覆盖；选「优先志愿」写 {zy:0, pri:true}。 */
export function applyZyAnswers(missing: Course[], values: number[], cache: ZyCacheMap): boolean {
  let updated = false;
  missing.forEach((c, i) => {
    if (c.zyPri) return;
    const v = values[i];
    if (v === ZY_PRI) {
      c.zyPri = true;
      c.zy = 0;
      cache[keyOf(c.code, c.seq)] = { zy: 0, typeCode: c.typeCode || '', typeLabel: c.typeLabel || '', confirmed: true, pri: true };
      updated = true;
      return;
    }
    if (v && v > 0) {
      c.zy = v;
      cache[keyOf(c.code, c.seq)] = { zy: c.zy, typeCode: c.typeCode || '', typeLabel: c.typeLabel || '', confirmed: true };
      updated = true;
    }
  });
  return updated;
}
