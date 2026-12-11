// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 展示行已选/候补标记（纯函数）
// 课程列表渲染的是 search.rows（服务端展示行副本），退课只清池 session.allCourses；
// 标记只在服务端查询落地时重跑，退课后没人重跑 → 卡片读到过期副本（用户报：退课后
// 卡片仍显示「已选」，须刷新/重进才恢复）。标记口径收拢到此，唯一写者、不联网、不 emit。
// ═══════════════════════════════════════════════════════════════
import { keyOf } from '../core/utils';

/** 按池口径（已选键 / 候补键）原地标记展示行：selected / isCandidate 以集合为准，
 *  集合里没有即为 false（池已清 → 展示行同步清） */
export function markRows(
  rows: { code: string; seq: string; selected?: boolean; isCandidate?: boolean }[],
  selKeys: Set<string>,
  candKeys: Set<string>,
): void {
  rows.forEach(r => {
    const k = keyOf(r.code, r.seq);
    r.selected = selKeys.has(k);
    r.isCandidate = candKeys.has(k);
  });
}
