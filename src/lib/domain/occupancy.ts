// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 草稿课程 → 自定义占用段（纯函数，无 svelte/DOM）
// 「这门课会占住哪些时段」与冲突检测/课表同源：一律走 spansOf（含学分启发式），
// 另写一套星期/钟点判断必然与课表块漂移。
// ═══════════════════════════════════════════════════════════════
import { hm, spansOf } from './time';
import type { Flag } from './types';

/** 一条待登记的占用段：day/begin/end/week 与 ManualEvent 同构，when 供提示语显示 */
export interface OccupancyDraft {
  day: number;
  begin: string;
  end: string;
  week: string;
  when: string;
}

/** 课程占用段；时间不可解析（无大节、文字说明也无钟点）→ []。
 *  baseFlag：草稿行入稿类型。DraftCourse 没有 attr/typeLabel，只有 baseFlag，直接送 spansOf
 *  会因 isSportsCourse 判 false 而把 1cr 体育登记成 12:15/21:45，与课块（1cr 体育视作 2cr 的
 *  11:25/20:55）对不上。故 baseFlag='ty' 时补 typeLabel='体育'，走 isSportsCourse 的 typeLabel
 *  判据（NOT_SPORTS_NAME 仍生效：航空体育等按非体育处理）。 */
export function occupancyOf(c: {
  code: string;
  seq: string;
  name: string;
  time?: string;
  note?: string;
  xkTextNote?: string;
  credits?: number;
  baseFlag?: Flag;
}): OccupancyDraft[] {
  const src = c.baseFlag === 'ty' ? { ...c, typeLabel: '体育' } : c;
  return spansOf(src).map(s => ({ day: s.dayN, begin: hm(s.begin), end: hm(s.end), week: s.week, when: s.when }));
}

/** 占用段身份：来源课班键（无则手工 code）+ 星期 + 起止 + 周次——重复登记去重 */
export function occupancyKey(o: { sourceKey?: string; code?: string; day: number; begin: string; end: string; week?: string }): string {
  return (o.sourceKey || o.code || '') + '|' + o.day + '|' + o.begin + '|' + o.end + '|' + (o.week || '');
}

/** 该课班（sourceKey = keyOf(code, seq)）是否已有派生占用 */
export function isOccupiedBy(list: { sourceKey?: string }[], key: string): boolean {
  return list.some(e => e.sourceKey === key);
}
