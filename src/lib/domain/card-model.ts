// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 课程卡视图模型（纯函数）：容量条 · 开课线 · 中签链 · 涨跌 · 折叠行数字 · 冲突摘要
// 组件只负责 $state（选择器/展开/busy）与事件；口径规则全在这里，可 vitest 直接覆盖。
// ═══════════════════════════════════════════════════════════════
import type { Course, Flag, ProbResult, QueueDatum } from './types';
import { ZY_LIMITS } from '../core/constants';
import { keyOf } from '../core/utils';
import { canAdjustZy, flagName, typeCodeToFlag } from './flags';
import {
  capacityStatus,
  cascadeOf,
  currentProbMeta,
  lockedOf,
  parseVolArr,
  priProb,
  probBg,
  probGridData,
  queueCapTitle,
  volColor,
  type CapacityStatus,
  type CascadeStatus,
  type VolColor,
} from './probability';
import { trendDelta, type VolPoint } from './probhist';
import { originOf, parseTimeSlots, slotDisplayName } from './time';
import { conflictsWithPreview, type PreviewSpan } from './conflict';

/** 开课线：已选/报名 少于 5 人有停开风险 */
export const OPEN_LINE = 5;

export interface ChainNode {
  key: string;
  label: string;
  pct: string;
  muted: boolean;
  color: string;
  ratio: string;
  active: boolean;
  title: string;
  flag: Flag;
  zy: number;
  /** 任选优先独立档（zy=0 占位；渲染走紫色药丸 +「优先」角标） */
  pri?: boolean;
}

export interface CardCapText {
  text: string;
  title: string;
  pct: number;
  color: string;
}

export interface CardMiniNum {
  text: string;
  color: string;
  title: string;
}

/** 任选优先档：「我符合优先」时卡片「我的概率」切到这一档（人数来自 (N) 前缀） */
export interface CardPriStat {
  /** 优先任选通道人数（(N) 前缀） */
  count: number;
  /** 优先通道中签结果（可争位 = 本批池 − 必修三档 − 限选三档） */
  prob: ProbResult;
}

export interface CardInput {
  course: Course;
  isQueuePhase: boolean;
  /** 未选课时选择器的当前「类型 × 志愿」（已选课按 typeCode/zy 覆盖） */
  selFlag: Flag;
  selZy: number;
  queueDataMap: Record<string, QueueDatum>;
  candidateCourses: Course[];
  /** 志愿可调性判定池（已选行） */
  allCourses: Course[];
  /** 课班历史概率点（涨跌用；缺失 → 不显示） */
  hist: VolPoint[] | undefined;
  /** 预览冲突时段表（CourseList 单次计算后下发） */
  conflictSpans: PreviewSpan[];
  /** 「我符合优先」（按课班记忆）：勾上 → 我的概率按优先档，不勾 → 按普通志愿 */
  priorityMine?: boolean;
}

export interface CardModel {
  vc: VolColor;
  meta: ReturnType<typeof currentProbMeta>;
  /** 任选优先档（无优先通道 → null；卡片据此显示「我符合优先」开关） */
  priStat: CardPriStat | null;
  curFlag: Flag;
  curZy: number;
  selZyDisp: number;
  /** 已选行的优先志愿声明（教务志愿格「优先志愿」；zy 恒 0，操作行显示「优先志愿」） */
  zyPri: boolean;
  /** 「我的概率」当前是否走优先档（zyPri 或开关勾上，且该课确有优先通道数据） */
  priActive: boolean;
  cs: CapacityStatus | null;
  cascade: CascadeStatus | null;
  capText: CardCapText | null;
  openRisk: { used: number; label: string } | null;
  chain: ChainNode[];
  delta: number | null;
  miniNum: CardMiniNum | null;
  conflicts: { name: string; day: string; slot: string }[];
  conflictMini: { label: string; title: string } | null;
  subText: string;
  origins: string;
  zyUp: boolean;
  zyDown: boolean;
  zyUpTitle: string;
  zyDownTitle: string;
}

const flagShort = (f: Flag): string => (f === 'bx' ? '必' : f === 'xx' ? '限' : f === 'rx' ? '任' : '体');

/** 该行是否带志愿统计（六字段任一非空）：数值字段按 >0 判，0 与缺省同义（无池/无报名） */
function hasVol(c: Course | null | undefined): boolean {
  if (!c) return false;
  const s = (v: string | undefined | null) => !!v && String(v).trim() !== '';
  return s(c.volRequired) || s(c.volElective) || s(c.volOptional) || s(c.volSports) || Number(c.volCapacity) > 0 || Number(c.volApplied) > 0;
}

/** 教师·课序·时间合并小字（折叠行与展开态标签行共用；title 保留原始时间串） */
function subTextOf(course: Course): string {
  const parts: string[] = [];
  if (course.teacher) parts.push(course.teacher);
  if (course.seq) parts.push(course.seq + '课序');
  const timeSlots = parseTimeSlots(course.time);
  if (timeSlots.length) {
    parts.push(timeSlots.map((s) => s.day + '·' + slotDisplayName(s.slot) + (s.week !== '全周' ? '(' + s.week + ')' : '')).join(' / '));
  } else if (course.time) {
    parts.push(course.time);
  }
  return parts.join(' · ');
}

/** 容量条文字：课余量「候补位次 · 已选X · 余Y · 排队Z」；预选「同志愿N争s · 已选锁定+优先」 */
function capTextOf(course: Course, isQueuePhase: boolean, cs: CapacityStatus | null, cand: Course | undefined, cascade: CascadeStatus | null, metaColor: string, vc: VolColor): CardCapText | null {
  if (isQueuePhase) {
    if (!cs) return null;
    const rem = cs.rem != null ? `余${cs.rem}` : '';
    const queue = cs.queue > 0 ? `排队${cs.queue}` : '';
    const base = `已选${cs.used}` + (rem ? ` · ${rem}` : '') + (queue ? ` · ${queue}` : '');
    const prefix = cand ? `候补第${cand.myPos}/${cand.queueTotal} · ` : '';
    return { text: prefix + base, title: queueCapTitle(cs), pct: cs.pct, color: vc.color };
  }
  const lo = lockedOf(course);
  if (cascade) {
    const denom = (lo && lo.cap) || cascade.pool;
    if (cascade.hasVol) {
      // 条宽=需求口径：上批锁定 + 本批报名(统计页已报) vs 总容量；文字仍显本档 同志愿N争s · 已选锁定+优先
      const used = (lo ? lo.locked : 0) + cascade.prior;
      const demand = (lo ? lo.locked : 0) + (Number(course.volApplied) || 0);
      return {
        text: `${cascade.peers}/${cascade.seats}` + (lo ? ` · 已选${used}` : ''),
        title: (lo ? `已选${lo.locked}(上批)+${cascade.prior}(优先)` : `已选${cascade.prior}(优先)`) + ` · 同志愿${cascade.peers}争${cascade.seats} · 总容量${denom}`,
        pct: Math.min(100, (demand / denom) * 100),
        color: metaColor,
      };
    }
  }
  // 本批志愿数据缺：回退搜索页裸数据（灰条）
  if (lo) {
    return {
      text: `已选${lo.locked} · 余${lo.rem}`,
      title: `已选${lo.locked} · 余${lo.rem} · 总容量${lo.cap}（本批志愿数据缺）`,
      pct: (lo.locked / lo.cap) * 100,
      color: '#9aa1ac',
    };
  }
  return null;
}

/** 开课线：课余量已选 / 预选 上批锁定+本批报名 少于 5 人有停开风险 */
function openRiskOf(course: Course, isQueuePhase: boolean, cs: CapacityStatus | null): { used: number; label: string } | null {
  if (isQueuePhase) {
    if (!cs) return null;
    if (cs.used <= 0 || cs.used >= OPEN_LINE) return null;
    return { used: cs.used, label: '已选' };
  }
  const lo = lockedOf(course);
  const used = (lo ? lo.locked : 0) + (Number(course.volApplied) || 0);
  if (used <= 0 || used >= OPEN_LINE) return null;
  return { used, label: '报名' };
}

/** 级联中签率链：节点=类型×志愿（9 格；任选有优先档时 10 格），ratio 每格必填（无数据 → '无数据'，
 *  组件显示 —）；当前选法格标 active 描蓝（优先行标优先格）；点击查看该志愿趋势 */
function chainOf(course: Course, isQueuePhase: boolean, curFlag: Flag, curZy: number, zyPri = false): ChainNode[] {
  if (isQueuePhase) return [];
  const out: ChainNode[] = [];
  for (const row of probGridData(course)) {
    for (const cell of row.cells) {
      const pri = !!cell.pri;
      const active = pri ? zyPri : !zyPri && row.flag === curFlag && cell.zy === curZy;
      const muted = (cell.prob ?? -1) < 0;
      const ratio = cell.ratioLabel || '无数据';
      const title = (pri ? '任选 优先任选' : `${flagName(row.flag)} ${cell.zy}志愿`) + ` · ${cell.percentLabel || cell.label}${ratio !== '无数据' ? ' · ' + ratio : ''} · 点击看趋势`;
      out.push({
        key: row.flag + (pri ? 'p' : cell.zy),
        label: pri ? '优先' : flagShort(row.flag) + cell.zy,
        pct: cell.percentLabel || cell.label || '—',
        muted,
        color: cell.color,
        ratio,
        active,
        title,
        flag: row.flag,
        zy: cell.zy,
        pri: pri || undefined,
      });
    }
  }
  return out;
}

/** 折叠行关键数字：已选显志愿档（优先档显「优先志愿」）；课余量「候补x/y · 余Y · 排队Z」；预选当前选法概率% */
function miniNumOf(course: Course, isQueuePhase: boolean, selZyDisp: number, zyPri: boolean, cs: CapacityStatus | null, cand: Course | undefined, vc: VolColor, meta: CardModel['meta']): CardMiniNum | null {
  if (course.selected) {
    if (zyPri) return { text: '优先志愿', color: '#07a150', title: course.typeLabel || '' };
    if (selZyDisp > 0) return { text: '第' + selZyDisp + '志愿', color: '#07a150', title: course.typeLabel || '' };
    return course.typeLabel ? { text: course.typeLabel, color: '#07a150', title: '' } : null;
  }
  if (isQueuePhase) {
    if (!cs) return null;
    const rem = cs.rem != null ? '余' + cs.rem : '';
    const q = cs.queue > 0 ? ' · 排队' + cs.queue : '';
    const prefix = cand ? `候补${cand.myPos ?? '?'}/${cand.queueTotal ?? '?'} · ` : '';
    return { text: prefix + rem + q, color: vc.color, title: queueCapTitle(cs) };
  }
  const ratio = meta.ratioLabel && meta.ratioLabel !== '无数据' ? ' · ' + meta.ratioLabel : '';
  return { text: meta.prob >= 0 ? (meta.percentLabel ?? '') : meta.label, color: meta.color, title: `${meta.flagLabel} ${meta.zy}志愿${ratio}` };
}

export function courseCardModel(input: CardInput): CardModel {
  const { course, isQueuePhase, selFlag, selZy, queueDataMap, candidateCourses, allCourses, hist, conflictSpans, priorityMine } = input;

  const key = keyOf(course.code, course.seq);
  const qd = queueDataMap[key];
  const cand = candidateCourses.find((cc) => keyOf(cc.code, cc.seq) === key);

  // ─── 概率取数同源（防御，不改口径）：展示行通常是搜索行，只带裸容量；志愿统计是按池行
  //     定向补拉的（fetchVolForPool），课表块也按池行取数。展示行完全没有志愿数据时借同课班
  //     池行，卡片与课表的概率才不会因列表来源不同而漂移；展示行自带数据时一律用展示行。
  //     subText/origins/conflicts 仍按 course。
  const live = allCourses.find((c) => keyOf(c.code, c.seq) === key) || null;
  const src = !hasVol(course) && live && hasVol(live) ? live : course;

  // ─── 用户当前选法（用户实测报：法语（第二外国语）提交/已选后卡标题成「任选 · 已选」、
  //     操作行只剩「任选」、9 格高亮跑到 3 志愿——实填 1 志愿）：展示行是搜索行，applyMarks
  //     只写 selected/isCandidate，不写 zy/typeCode；志愿号与类型码的权威在池行
  //     （session.allCourses，assignZy 写入）。已选时从池行取，取不到即「未知」（0/空），
  //     不得兜底成 3 志愿，否则高亮错格、概率错档。0 的下游：cascade=null（不编造志愿档，
  //     容量条走 locked 回退）、chain 无 active、meta 为「无数据」。
  const selState = course.selected && live ? live : course;
  const vc = volColor(src, isQueuePhase);
  const curFlag: Flag = course.selected ? typeCodeToFlag(selState.typeCode || course.typeCode) : selFlag;
  /** 优先志愿：教务已选表的志愿格已声明我在优先档（池行权威）→ zy 恒 0，不造 1/2/3 */
  const zyPri = !!(course.selected && selState.zyPri);
  const curZy = zyPri ? 0 : course.selected ? Number(selState.zy) || Number(course.zy) || 0 : selZy;
  /** 操作行「第N志愿」：0 = 志愿号未知（只显类型名），未选不表示已选志愿号 */
  const selZyDisp = course.selected ? curZy : 0;
  // ─── 普通志愿口径：容量条 / 涨跌恒按它（容量条是对整体需求的条，不是「我的概率」）───
  const normalMeta = currentProbMeta(src, curFlag, curZy);
  // ─── 任选优先档：优先人数来自 volOptional 的 (N) 前缀，概率走 priProb（独立通道）。
  //     课余量阶段没有志愿统计 → null；教务声明优先（zyPri）与「我符合优先」开关同源：
  //     两者都只切「我的概率」口径（meta/miniNum/操作行按钮），链格与容量条不受影响。───
  const pri = isQueuePhase ? null : priProb(src);
  const priStat: CardPriStat | null = pri ? { count: parseVolArr(src.volOptional)?.priority || 0, prob: pri } : null;
  const priOn = zyPri || !!priorityMine;
  const meta = priOn && priStat
    ? { ...priStat.prob, flagLabel: '任选', zy: curZy, bg: probBg(priStat.prob.color) }
    : normalMeta;

  const cs = isQueuePhase ? capacityStatus(src, qd) : null;
  const cascade = isQueuePhase || curZy <= 0 ? null : cascadeOf(src, curFlag, curZy);

  const conflicts = conflictSpans.length ? conflictsWithPreview(course, conflictSpans) : [];
  const first = conflicts[0];
  const conflictMini = first
    ? {
        label: `冲突 ${first.day}${first.slot} ${first.name}` + (conflicts.length > 1 ? ` +${conflicts.length - 1}` : ''),
        title: '时间冲突：' + conflicts.map((cf) => `${cf.day}${cf.slot} 与「${cf.name}」`).join('；'),
      }
    : null;

  // 志愿可调：判定与 title 一律按解析后的 curZy（原按 course.zy，展示行无志愿号时误差；
  // 不可调的目标档位不入 canAdjustZy——0/未知一律禁用）；canAdjustZy 的口径不变。
  // 优先志愿行：教务侧优先档能否改回 1-3 未知 → ▲▼ 一律禁用并说明原因（不猜）。
  const zyPriTitle = '教务显示优先志愿，暂不支持在此改档';
  const zyUpOk = !zyPri && !!(course.selected && curZy > 1 && canAdjustZy(allCourses, course, curZy - 1, ZY_LIMITS));
  const zyDownOk = !zyPri && !!(course.selected && curZy > 0 && curZy < 3 && canAdjustZy(allCourses, course, curZy + 1, ZY_LIMITS));

  return {
    vc,
    meta,
    priStat,
    curFlag,
    curZy,
    selZyDisp,
    zyPri,
    priActive: !!(priOn && priStat),
    cs,
    cascade,
    capText: capTextOf(src, isQueuePhase, cs, cand, cascade, normalMeta.color, vc),
    openRisk: openRiskOf(src, isQueuePhase, cs),
    chain: chainOf(src, isQueuePhase, curFlag, curZy, zyPri),
    delta: isQueuePhase ? null : trendDelta(hist, curFlag, curZy),
    miniNum: miniNumOf(src, isQueuePhase, selZyDisp, zyPri, cs, cand, vc, meta),
    conflicts,
    conflictMini,
    subText: subTextOf(course),
    origins: originOf(course.code),
    zyUp: zyUpOk,
    zyDown: zyDownOk,
    zyUpTitle: zyPri ? zyPriTitle : course.selected && curZy > 1 ? (zyUpOk ? '升为第' + (curZy - 1) + '志愿' : '该志愿名额已满') : '',
    zyDownTitle: zyPri ? zyPriTitle : course.selected && curZy > 0 && curZy < 3 ? (zyDownOk ? '降为第' + (curZy + 1) + '志愿' : '该志愿名额已满') : '',
  };
}
