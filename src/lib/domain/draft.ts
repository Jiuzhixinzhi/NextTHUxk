// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 草稿模型（纯函数：构建 / 差量对齐）
// 草稿 = 可直接编辑的命名方案集合，活跃草稿 = 当前编辑目标。
// ═══════════════════════════════════════════════════════════════
import type { Course, Draft, DraftCourse, Flag } from './types';
import { allowedFlags, baseFlag, entryBaseFlag, typeCodeToFlag } from './flags';
import { keyOf } from '../core/utils';

export function draftCourseFrom(c: Course, flag: Flag, zy: number, fallbackFlag: Flag = 'rx'): DraftCourse {
  // 优先志愿行：教务已声明优先档 → 快照 zyPri/zy=0（不把 zy 兜底成 1/2/3）
  const pri = !!c.zyPri;
  return {
    code: c.code,
    seq: c.seq || '0',
    name: c.name,
    teacher: c.teacher || '',
    time: c.time || '',
    credits: c.credits || 0,
    flag,
    zy: pri ? 0 : parseInt(String(zy), 10) || 3,
    zyPri: pri || undefined,
    baseFlag: entryBaseFlag(c) || fallbackFlag,
    note: c.note || c.xkTextNote || '', // 外校真实时间载体
    queued: c.isCandidate && !c.selected ? true : undefined,
  };
}

/** 已选行 → 草稿条目（typeCode 含体育；zy 兜底 3；flag 必须落在 baseFlag 允许集内，
 *  否则 typeCode 缺失时 typeCodeToFlag 兜底 'bx' 会与 baseFlag='rx' 失配，下拉框渲染成空白）。
 *  优先志愿行保留 zyPri 快照且 zy=0（不造 1/2/3）。 */
export function draftCourseFromSelected(c: Course): DraftCourse {
  const bf = entryBaseFlag(c);
  const f = typeCodeToFlag(c.typeCode);
  const pri = !!c.zyPri;
  return {
    code: c.code,
    seq: c.seq || '0',
    name: c.name,
    teacher: c.teacher || '',
    time: c.time || '',
    credits: c.credits || 0,
    flag: allowedFlags(bf).includes(f) ? f : bf,
    zy: pri ? 0 : c.zy || 3,
    zyPri: pri || undefined,
    baseFlag: bf,
    note: c.note || c.xkTextNote || '',
    queued: c.isCandidate && !c.selected ? true : undefined,
  };
}

/** 草稿条目破损态修复：baseFlag 缺失/非法归 rx；flag 不在允许集 → 重置 baseFlag；
 *  志愿号非 1/2/3 → 归 3。优先志愿行（zyPri）不套 1-3 约束：zy 恒 0。 */
export function repairDraftCourse(c: DraftCourse): boolean {
  let changed = false;
  const raw = c.baseFlag as Flag | undefined;
  if (raw !== 'ty' && raw !== 'bx' && raw !== 'xx' && raw !== 'rx') {
    c.baseFlag = 'rx';
    changed = true;
  }
  const bf = c.baseFlag as Flag;
  if (!allowedFlags(bf).includes(c.flag)) {
    c.flag = bf;
    changed = true;
  }
  if (c.zyPri) {
    if (c.zy !== 0) {
      c.zy = 0;
      changed = true;
    }
    return changed;
  }
  const z = parseInt(String(c.zy), 10);
  if (!z || z < 1 || z > 3) {
    c.zy = 3;
    changed = true;
  }
  return changed;
}

// ─── 已选并入草稿（纯合并逻辑；存储/通知等副作用由调用方编排） ───

export interface MergeSelectedIns {
  added: number;
  /** 已在稿且无需任何回写（zy/学分/排队态均一致，且无破损修复） */
  skipped: number;
  /** 已在稿但被回写的行数（志愿/学分/排队态任一变化，或顺手修复破损） */
  synced: number;
}

/** 已选整表并入草稿：按课班去重；已在稿的行以服务端真实 zy / 学分 / 排队态回写
 *  （zy>0 才同步；学分仅在服务端 >0 时补足；flag 不动）。优先志愿行按服务端 zyPri
 *  纠正快照（旧稿的 3 志愿 → zyPri/zy=0）。 */
export function mergeSelectedIntoDraft(d: Draft, selected: Course[]): MergeSelectedIns {
  let added = 0,
    skipped = 0,
    synced = 0;
  const index = new Map<string, DraftCourse>();
  d.courses.forEach(c => index.set(draftKeyOf(c), c));
  selected.forEach(row => {
    const key = draftKeyOf(row);
    const exist = index.get(key);
    if (exist) {
      let touched = repairDraftCourse(exist);
      let didSync = false;
      if (row.zyPri) {
        // 服务端权威优先档：快照落 zyPri/zy=0（不参与数值志愿回写）
        if (!exist.zyPri || exist.zy !== 0) {
          exist.zyPri = true;
          exist.zy = 0;
          touched = true;
          didSync = true;
        }
      } else {
        if (exist.zyPri) {
          // 教务不再显示优先档 → 交回数值志愿口径
          exist.zyPri = undefined;
          exist.zy = 0;
          touched = true;
          didSync = true;
        }
        const realZy = Math.max(0, parseInt(String(row.zy), 10)) || 0;
        if (realZy > 0 && exist.zy !== realZy) {
          exist.zy = realZy;
          touched = true;
          didSync = true;
        }
      }
      // 学分回填同步：服务端列位漂移时草稿快照为 0，池行回填后补齐（用户报形势与政策）
      if (row.credits && Number(row.credits) > 0 && Number(exist.credits) !== Number(row.credits)) {
        exist.credits = Number(row.credits);
        touched = true;
        didSync = true;
      }
      // 排队态同步：正选↔候补切换（退队/转正后清标记）
      const q = !!(row.isCandidate && !row.selected);
      if (!!exist.queued !== q) {
        exist.queued = q || undefined;
        touched = true;
        didSync = true;
      }
      if (didSync) synced++;
      else if (!touched) skipped++;
      return;
    }
    const dc = draftCourseFromSelected(row);
    index.set(key, dc);
    d.courses.push(dc);
    added++;
  });
  return { added, skipped, synced };
}

/** 新草稿（纯函数：id/createdAt 由调用方注入——原内嵌 Date.now() 同 ms 双击会撞 id） */
export function newDraft(name: string, courses: DraftCourse[], id: number, createdAt: number = id): Draft {
  return { id, name, courses: [...courses], createdAt };
}

export function draftKeyOf(c: { code: string; seq: string | number }) {
  return keyOf(c.code, c.seq);
}

/** 差量对齐（用户定稿）：复合键相同且志愿/属性一致才算重合，重合课不退不重选；
 *  已选侧信息不全（zy=0/typeCode 空，兜底路径）→ 视为不一致退+重选。
 *  优先志愿（zyPri）例外：两侧都是优先档即视为一致（数值志愿无意义）；只有一侧是优先档
 *  时不退不选（教务侧优先档没有可提交的数值目标，改了也提交不了）并把差异计入 priHeld。 */
export interface DraftDiff {
  kept: Course[];
  toDrop: Course[];
  toAdd: DraftCourse[];
  /** 因优先档目标值未知而搁置/跳过的差异行数（提交提示用；0 = 无） */
  priHeld: number;
}

export function sameAsDraft(selected: Course, dc: DraftCourse): boolean {
  if (!selected.typeCode) return false;
  if (typeCodeToFlag(selected.typeCode) !== (dc.flag || 'bx')) return false;
  // 两边都优先：志愿档一致（数值 zy 不参与比较）
  if (selected.zyPri && dc.zyPri) return true;
  return !!selected.zy && (parseInt(String(dc.zy), 10) || 3) === selected.zy;
}

export function draftDiff(currentSelected: Course[], draftCourses: DraftCourse[]): DraftDiff {
  const curMap = new Map<string, Course>();
  currentSelected.forEach(s => curMap.set(keyOf(s.code, s.seq), s));
  const draftMap = new Map<string, DraftCourse>();
  draftCourses.forEach(c => {
    const k = keyOf(c.code, c.seq);
    if (!draftMap.has(k)) draftMap.set(k, c);
  });
  let priHeld = 0;
  const kept: Course[] = [];
  const toDrop: Course[] = [];
  currentSelected.forEach(s => {
    const k = keyOf(s.code, s.seq);
    const c = draftMap.get(k);
    if (!c) {
      toDrop.push(s);
      return;
    }
    if (sameAsDraft(s, c)) {
      kept.push(s);
      return;
    }
    // 优先档：不退（退掉也提交不回优先档）——两侧只要有一边是优先档就搁置
    if (s.zyPri || c.zyPri) {
      priHeld++;
      kept.push(s);
      return;
    }
    toDrop.push(s);
  });
  const toAdd: DraftCourse[] = [];
  const addedKeys = new Set<string>();
  draftCourses.forEach(c => {
    if (c.queued) return; // 排队中课程不参与差量提交（退队走候选队列/卡片）
    const k = keyOf(c.code, c.seq);
    const cur = curMap.get(k);
    if (cur && sameAsDraft(cur, c)) return;
    if (c.zyPri) {
      // 优先快照：教务侧无数值志愿目标 → 不提交（未与已选重合的才算搁置）
      if (!cur) priHeld++;
      return;
    }
    if (cur && cur.zyPri) return; // 已选优先行不动（上方 toDrop 侧已计入 priHeld）
    if (addedKeys.has(k)) return;
    addedKeys.add(k);
    toAdd.push(c);
  });
  return { kept, toDrop, toAdd, priHeld };
}

/** 草稿载入/备份时补 baseFlag 缺位（旧数据迁移语义；不含池中行时兜底 rx） */
export function repairDraftCourses(courses: DraftCourse[], pool: Course[], fallback = 'rx'): boolean {
  let changed = false;
  courses.forEach(c => {
    if (!c.baseFlag) {
      const ac = pool.find(x => x.code === c.code);
      c.baseFlag = ac ? baseFlag(ac) : (fallback as Flag);
      changed = true;
    }
  });
  return changed;
}
