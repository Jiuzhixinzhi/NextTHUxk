// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 跳转定位匹配（纯函数）：课表/草稿/培养方案 → 搜索列表高亮目标
// 身份仲裁（上游 #33「课序会骗人」同款分层）：课序会陈旧/缺位，教师才是最高身份。
// 匹配序：课号+课序+教师 → 课号+教师（唯一直认；多师时按课序判，判不出不冒认）→
// 课号+课序（旧行为兜底）→ 放弃高亮。课号粒度（seq='0'，如培养方案条目）：
// 该课任一课序即达，不再白爬全量（上游 67053db）。
// ═══════════════════════════════════════════════════════════════
import type { Course } from './types';
import { normSeq } from '../core/utils';
import { normTeacher, teacherHit } from './match';

/**
 * 在已按关键词过滤的行里定位跳转目标（rows 须已按 q 过滤；idx 为传入行序）。
 * @returns 命中行与其在 rows 中的下标；判不出返回 null（诚实缺省，绝不冒认同名首行）
 */
export function findJumpTarget(
  rows: Course[],
  opts: { code: string; seq?: string; teacher?: string },
): { row: Course; idx: number } | null {
  const code = opts.code;
  if (!code) return null;
  const seq = normSeq(opts.seq || '0');
  // 课号粒度（培养方案 seq='0'）：该课任一课序即达，教师给定时优先教师命中
  const codeGrain = !opts.seq || seq === '0';
  const teacher = normTeacher(opts.teacher);
  const sameCode = rows.filter(r => String(r.code) === String(code));
  let row: Course | null = null;
  if (codeGrain) {
    row = (teacher ? sameCode.find(r => teacherHit(r, teacher)) : undefined) || sameCode[0] || null;
  } else {
    // ① 课号+课序+教师 全信号
    row = sameCode.find(r => normSeq(r.seq || '0') === seq && teacherHit(r, teacher)) || null;
    // ② 课号+教师：唯一直认；同师多班须课序在师内判得出，判不出不冒认
    if (!row && teacher) {
      const hits = sameCode.filter(r => teacherHit(r, teacher));
      if (hits.length === 1) row = hits[0]!;
      else if (hits.length > 1) row = hits.find(r => normSeq(r.seq || '0') === seq) || null;
    }
    // ③ 课号+课序（旧行为兜底）
    if (!row) row = sameCode.find(r => normSeq(r.seq || '0') === seq) || null;
  }
  return row ? { row, idx: rows.indexOf(row) } : null;
}
