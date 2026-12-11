// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 冲突检测（区间重叠制，OneTHU 同款语义）
// 课程大节 → 钟点区间，外校课走文字说明钟点，自定义占用直接用钟点区间；
// 跨边界部分重叠、周次不相交（1-8 周 vs 9-16 周、单周 vs 双周）均能正确判定。
// ═══════════════════════════════════════════════════════════════
import type { Course, ManualEvent } from './types';
import { DAY_NAMES, slotDisplayName, spansOf, weeksOverlap, type TimeSpan } from './time';
import { keyOf } from '../core/utils';

export interface Conflict {
  day: string;
  slot: string;
  a: string;
  b: string;
}

/** 唯一重叠判据（检测与预览共用）：同星期 + 钟点区间相交 + 周次占用相交 */
export function spansIntersect(a: TimeSpan, b: TimeSpan): boolean {
  return a.dayN === b.dayN && a.begin < b.end && b.begin < a.end && weeksOverlap(a.occ, b.occ);
}

/** 行身份：课派生占用（带 sourceKey）归并到来源课班键——课程与自己的影子占用不得互判冲突 */
export function rowKeyOf(c: Course | ManualEvent): string {
  const me = c as ManualEvent;
  if (me.manual === true && me.sourceKey) return me.sourceKey;
  return keyOf(c.code, c.seq);
}

export function detectConflicts(courses: (Course | ManualEvent)[], manualEvents: ManualEvent[]): Conflict[] {
  const spans: { span: TimeSpan; name: string; key: string }[] = [];
  const conflicts: Conflict[] = [];
  // 同一次判定里同一对行只报一条：A 与它的影子同处一格时，否则会「A 与 B 冲突」报两遍
  const seen = new Set<string>();
  for (const c of courses.concat(manualEvents)) {
    const key = rowKeyOf(c);
    for (const span of spansOf(c)) {
      for (const s of spans) {
        if (s.key === key) continue; // 同源影子不互判
        if (!spansIntersect(s.span, span)) continue;
        const slot = slotDisplayName(span.when);
        // 去重键按「日 | a,b 排序 | 两段区间排序」：与行顺序、主角/配角方向无关。
        // 不用 slot 文本——同一格在课行是「2大节」、在影子占用（钟点串）是「09:50-11:25」，
        // 换成区间身份才能在两种表示之间认出「同一次冲突」。
        const pair = s.name < c.name ? s.name + ',' + c.name : c.name + ',' + s.name;
        const iv = [s.span.begin + '-' + s.span.end, span.begin + '-' + span.end].sort().join('~');
        const dk = span.dayN + '|' + pair + '|' + iv;
        if (seen.has(dk)) continue;
        seen.add(dk);
        conflicts.push({ day: DAY_NAMES[span.dayN - 1]!, slot, a: s.name, b: c.name });
      }
      spans.push({ span, name: c.name, key });
    }
  }
  return conflicts;
}

// ─── 预览冲突（草稿/已选/候补行 + 自定义占用的时段表）───────────

/** 预览时段：带行身份（rowKeyOf：课派生占用归一来源课班，自排除不受 '01'/'1' 拼写影响）的占用区间 */
export interface PreviewSpan extends TimeSpan {
  key: string;
  name: string;
}

/** 行 → 时段表（已选/候补/草稿 + 自定义占用） */
export function buildPreviewSpans(previewRows: (Course | ManualEvent)[], manualEvents: ManualEvent[]): PreviewSpan[] {
  const out: PreviewSpan[] = [];
  for (const pc of previewRows.concat(manualEvents)) {
    const key = rowKeyOf(pc);
    const name = pc.name || pc.code;
    for (const span of spansOf(pc)) out.push({ ...span, key, name });
  }
  return out;
}

export function conflictsWithPreview(course: Course, spans: PreviewSpan[]): { name: string; day: string; slot: string }[] {
  if (!spans.length) return [];
  const selfKey = keyOf(course.code, course.seq);
  const conflicts: { name: string; day: string; slot: string }[] = [];
  const seen = new Set<string>();
  for (const mine of spansOf(course)) {
    for (const h of spans) {
      if (h.key === selfKey) continue;
      if (!spansIntersect(mine, h)) continue;
      // 去重键按「行名 + 日 + 钟点区间」：同一来源课的行与其影子占用 when 写法不同
      // （「2大节」vs「09:50-11:25」），用区间身份才能在「先登记占用、后变已选」时只报一次。
      const k = h.name + '|' + h.dayN + '|' + h.begin + '-' + h.end;
      if (seen.has(k)) continue;
      seen.add(k);
      conflicts.push({ name: h.name, day: DAY_NAMES[h.dayN - 1]!, slot: slotDisplayName(h.when) });
    }
  }
  return conflicts;
}
