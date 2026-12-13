// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 草稿状态：命名方案集合 + 活跃草稿 + 预览目标
// 草稿 = 可直接编辑的工作集；卡片「加入草稿」= 加入活跃草稿（不提交正选），
// 且硬阻断新的时间冲突（对活跃草稿 + 自定义占用做区间重叠检测）。
// ═══════════════════════════════════════════════════════════════
import type { Course, Draft, DraftCourse, Flag } from '../domain/types';
import { TAG } from '../core/constants';
import { keyOf } from '../core/utils';
import { K, store } from '../storage/store';
import {
  draftCourseFrom,
  draftDiff,
  draftKeyOf,
  mergeSelectedIntoDraft,
  newDraft,
  repairDraftCourse,
  repairDraftCourses,
} from '../domain/draft';
import { allowedFlags, baseFlag } from '../domain/flags';
import { detectConflicts } from '../domain/conflict';
import { previewJoinRows } from '../domain/preview';
import { fetchSelectedCourses } from '../api/records';
import { dropCourse, submitCourse } from '../api/write';
import { confirmDialog, manualCopyDialog, promptDialog } from './modal.svelte.ts';
import { showToast, showXkResult } from './toast.svelte.ts';
import { onLaunchDone, onSelectedChanged } from './bus.svelte.ts';
import { refreshPlanCoverage, refreshSelected, selectedPreviewRows, knoteRemember, session } from './session.svelte.ts';

export type PreviewTarget = { kind: 'selected' } | { kind: 'draft'; id: number };
export const draftStore = $state({
  drafts: [] as Draft[],
  activeId: 0,
  preview: { kind: 'selected' } as PreviewTarget,
  expandedId: 0,
  promoting: false,
});

export const MAX_DRAFTS = 5;

/** 草稿 id 单调生成：以 Date.now() 起、只增——同 ms 连续新建（双击/导入）不撞 id */
let lastDraftId = 0;
export function nextDraftId(): number {
  lastDraftId = Math.max(Date.now(), lastDraftId + 1);
  return lastDraftId;
}

/** 活跃草稿（优先 activeId；无 ID 时取第一份）——纯函数，组件以 $derived 包裹 */
export function activeDraftNow(): Draft | undefined {
  return draftStore.drafts.find(d => d.id === draftStore.activeId) || draftStore.drafts[0];
}

export function previewCoursesNow(): DraftCourse[] {
  const p = draftStore.preview;
  if (p.kind === 'selected') return selectedPreviewRows() as DraftCourse[];
  const d = draftStore.drafts.find(x => x.id === p.id);
  return d ? d.courses : [];
}

/** 预览行（join 池行 note/time；当前已选含候补） */
export function previewRowsNow(): Course[] {
  const p = draftStore.preview;
  if (p.kind === 'selected') {
    return previewJoinRows(selectedPreviewRows() as Course[], session.allCourses, session.knote);
  }
  const d = draftStore.drafts.find(x => x.id === p.id);
  if (!d) return [];
  return d.courses as unknown as Course[];
}

export function previewIsSelected(): boolean {
  return draftStore.preview.kind === 'selected';
}

function persistSoon(): void {
  debouncedPersist();
}
let saveT: ReturnType<typeof setTimeout> | undefined;
function debouncedPersist(): void {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    saveT = undefined;
    try {
      store.set(K.drafts, JSON.parse(JSON.stringify(draftStore.drafts)));
    } catch (e) {
      console.warn(TAG, 'drafts persist:', e);
    }
  }, 300);
}

export function setPreview(kind: PreviewTarget): void {
  draftStore.preview = kind;
}

export async function loadDrafts(): Promise<void> {
  // 坏形态自愈：storage 可能被异物写成真值非数组（同理 staticData.plan 故障类）
  draftStore.drafts = await store.getArray<Draft>(K.drafts).catch(() => []);
  if (draftStore.drafts.some(d => !d.id)) {
    draftStore.drafts.forEach(d => {
      if (!d.id) d.id = Date.now();
    });
  }
  let migrated = false;
  draftStore.drafts.forEach(d => {
    // 单份草稿的 courses 也可能是坏形态（外部写入），先归一再遍历
    if (!Array.isArray(d.courses)) d.courses = [];
    d.courses.forEach(c => {
      if (!c.baseFlag) {
        const ac = session.allCourses.find(x => x.code === c.code);
        c.baseFlag = ac ? baseFlag(ac) : 'rx';
        migrated = true;
      }
      if (repairDraftCourse(c)) migrated = true;
    });
  });
  // 草稿 ID 全局唯一（备份导入/旧数据可能撞 id：each (d.id) 键控崩溃）
  const seenIds = new Set<number>();
  let idFixed = false;
  draftStore.drafts.forEach((d, i) => {
    if (!d.id || seenIds.has(d.id)) {
      d.id = Date.now() + i;
      idFixed = true;
    }
    seenIds.add(d.id);
  });
  if (idFixed) migrated = true;
  if (migrated) persistSoon();
  if (draftStore.activeId && !draftStore.drafts.some(d => d.id === draftStore.activeId)) draftStore.activeId = draftStore.drafts[0]?.id || 0;
  if (!draftStore.activeId) draftStore.activeId = draftStore.drafts[0]?.id || 0;
  if (session.allCourses.length) refreshCoverage();
}

function refreshCoverage(): void {
  refreshPlanCoverage(draftStore.drafts.map(d => d.courses));
}

// 首开时序：openWorkbench 先 loadDrafts（此时池为空、上面漏算）后 launch —— launch 完成后补算
onLaunchDone(() => {
  if (session.allCourses.length) refreshCoverage();
});
// 退选/提交草稿等已选变更 → 覆盖数重算
onSelectedChanged(() => refreshCoverage());

/** 保证存在活跃草稿（首个加入自动创建） */
export function ensureActiveDraft(): Draft {
  let d = activeDraftNow();
  if (!d) {
    d = newDraft('草稿' + (draftStore.drafts.length + 1), [], nextDraftId());
    draftStore.drafts.push(d);
    draftStore.activeId = d.id;
    persistSoon();
  }
  return d;
}

type AddResult = { ok: boolean; msg: string };

/** 卡片「加入草稿」：不提交正选；硬阻断新的时间冲突（对活跃草稿 + 自定义占用） */
export function addCourseToActive(c: Course, flag: Flag, zy: number): AddResult {
  const d = ensureActiveDraft();
  const key = draftKeyOf(c);
  if (d.courses.some(s => draftKeyOf(s) === key)) return { ok: false, msg: '该课程已在草稿' + (draftStore.drafts.length ? '「' + d.name + '」' : '') + '中' };
  const dc = draftCourseFrom(c, flag, zy, baseFlag(c));
  const candidateLike = { ...dc, manual: false as const, day: undefined, begin: undefined, end: undefined } as Course;
  const conflicts = detectConflicts(
    (d.courses as unknown as Course[]).concat([candidateLike]),
    session.manualEvents,
  ).filter(x => x.a === dc.name || x.b === dc.name);
  if (conflicts.length) {
    const c0 = conflicts[0]!;
    return { ok: false, msg: '新增会与「' + (c0.a === dc.name ? c0.b : c0.a) + '」在 ' + c0.day + ' ' + c0.slot + ' 冲突——已阻止加入' };
  }
  d.courses.push(dc);
  knoteRemember(c.code, c.seq, c.note || c.xkTextNote || '', c.time || '');
  persistSoon();
  refreshCoverage();
  return { ok: true, msg: '已加入草稿「' + d.name + '」' };
}

/** 活跃草稿：改 flag/zy */
export function updateActiveCourse(idx: number, patch: Partial<Pick<DraftCourse, 'flag' | 'zy'>>): void {
  const d = activeDraftNow();
  if (!d || !d.courses[idx]) return;
  Object.assign(d.courses[idx]!, patch);
  persistSoon();
  refreshCoverage();
}

export function removeActiveCourse(idx: number): void {
  const d = activeDraftNow();
  if (!d || !d.courses[idx]) return;
  const name = d.courses[idx]!.name;
  d.courses.splice(idx, 1);
  persistSoon();
  refreshCoverage();
  showToast(true, '已从草稿「' + d.name + '」移除「' + name + '」');
}

/** 任意草稿行修改（非活跃草稿的展开编辑） */
export function updateDraftCourse(draftId: number, idx: number, patch: Partial<Pick<DraftCourse, 'flag' | 'zy'>>): void {
  const d = draftStore.drafts.find((x) => x.id === draftId);
  if (!d || !d.courses[idx]) return;
  Object.assign(d.courses[idx]!, patch);
  persistSoon();
  refreshCoverage();
}

export function removeDraftCourse(draftId: number, idx: number): void {
  const d = draftStore.drafts.find((x) => x.id === draftId);
  if (!d || !d.courses[idx]) return;
  d.courses.splice(idx, 1);
  persistSoon();
  refreshCoverage();
}

export async function createDraft(): Promise<void> {
  if (draftStore.drafts.length >= MAX_DRAFTS) {
    showToast(false, '草稿已满（' + MAX_DRAFTS + '/' + MAX_DRAFTS + '），请先删除一份');
    return;
  }
  const name = await promptDialog('新建草稿', '草稿' + (draftStore.drafts.length + 1));
  const d = newDraft((name || '').trim() || '草稿' + (draftStore.drafts.length + 1), [], nextDraftId());
  draftStore.drafts.push(d);
  draftStore.activeId = d.id;
  persistSoon();
  refreshCoverage();
  showToast(true, '已新建草稿「' + d.name + '」');
}

export function setActive(id: number): void {
  draftStore.activeId = id;
}

export function toggleExpand(id: number): void {
  draftStore.expandedId = draftStore.expandedId === id ? 0 : id;
}

export async function deleteDraft(id: number): Promise<void> {
  const d = draftStore.drafts.find(x => x.id === id);
  if (!d) return;
  if (!(await confirmDialog('删除草稿「' + d.name + '」？', '删除后无法恢复（导出分享可留档）。'))) return;
  const wasActive = draftStore.activeId === id;
  draftStore.drafts = draftStore.drafts.filter(x => x.id !== id);
  if (wasActive) draftStore.activeId = draftStore.drafts[0]?.id || 0;
  if (draftStore.preview.kind === 'draft' && draftStore.preview.id === id) draftStore.preview = { kind: 'selected' };
  if (draftStore.expandedId === id) draftStore.expandedId = 0;
  persistSoon();
  refreshCoverage();
  showToast(true, '已删除草稿「' + d.name + '」');
}

export async function renameDraft(id: number): Promise<void> {
  const d = draftStore.drafts.find(x => x.id === id);
  if (!d) return;
  const name = await promptDialog('重命名草稿', d.name);
  if (!name || !name.trim() || name.trim() === d.name) return;
  d.name = name.trim();
  persistSoon();
  showToast(true, '已重命名为「' + d.name + '」');
}

/** 已选/候补载入：当前已选 + 候补队列快照并入活跃草稿（按课班去重；已在稿行回写真实志愿/学分/排队态）。
 *  排队期「存当前选课」语义（上游 PR #53 同款）：快照含候补行，排队徽章由池行状态派生；
 *  候补行带 queued 标记，不参与差量提交。 */
export function loadSelectedIntoActive(): AddResult {
  const snapshot = selectedPreviewRows();
  if (!snapshot.length) return { ok: false, msg: '没有已选/候补课程' };
  const selCount = snapshot.filter(c => c.selected).length;
  const candCount = snapshot.filter(c => !c.selected && (c.isCandidate || session.candidateCourses.some(x => keyOf(x.code, x.seq) === keyOf(c.code, c.seq)))).length;
  const d = ensureActiveDraft();
  const { added, skipped, synced } = mergeSelectedIntoDraft(d, snapshot);
  snapshot.forEach(row => {
    knoteRemember(row.code, row.seq, row.note || row.xkTextNote || '', row.time || '');
  });
  const srcLabel = candCount ? '（已选 ' + selCount + ' · 候补 ' + candCount + '）' : '';
  if (!added) {
    if (synced) {
      persistSoon();
      refreshCoverage();
      return { ok: true, msg: '所选正选/候补课程均已在草稿「' + d.name + '」中（已同步 ' + synced + ' 门状态）' };
    }
    return { ok: false, msg: '所选正选/候补课程均已在草稿「' + d.name + '」中' };
  }
  persistSoon();
  refreshCoverage();
  return { ok: true, msg: '已载入 ' + added + ' 门到草稿「' + d.name + '」' + srcLabel + (skipped ? '（跳过已在稿 ' + skipped + ' 门）' : '') + (synced ? ' · 同步 ' + synced + ' 门状态' : '') };
}

/** JSON 导入（分享格式）：并入活跃草稿 */
export function importJson(jsonStr: string): AddResult {
  let data: { name?: string; courses: unknown[] };
  try {
    data = JSON.parse(jsonStr.trim());
  } catch {
    return { ok: false, msg: '导入失败: JSON 解析错误' };
  }
  if (!Array.isArray(data.courses)) return { ok: false, msg: '导入失败: 数据格式错误' };
  const d = ensureActiveDraft();
  let added = 0;
  const seen = new Set(d.courses.map(draftKeyOf));
  data.courses.forEach((raw: unknown) => {
    const c = raw as Partial<DraftCourse>;
    if (!c || typeof c !== 'object' || !c.code) return;
    const k = keyOf(c.code, c.seq);
    if (seen.has(k)) return;
    seen.add(k);
    const fallbackFlag = (c.baseFlag as Flag) || 'rx';
    const pri = c.zyPri === true;
    const push: DraftCourse = {
      code: c.code,
      seq: c.seq || '0',
      name: c.name || '',
      teacher: c.teacher || '',
      time: c.time || '',
      credits: c.credits || 0,
      flag: (c.flag as Flag) || fallbackFlag,
      zy: pri ? 0 : parseInt(String(c.zy), 10) || 3,
      // 优先志愿快照：旧导出/旧文件没有该字段 → undefined（按数值志愿处理）
      zyPri: pri || undefined,
      baseFlag: fallbackFlag,
      note: c.note || '',
      queued: c.queued === true ? true : undefined,
    };
    const ac = session.allCourses.find(x => keyOf(x.code, x.seq) === keyOf(c.code || '', c.seq));
    if (!push.baseFlag) push.baseFlag = ac ? baseFlag(ac) : fallbackFlag;
    d.courses.push(push);
    knoteRemember(push.code, push.seq, push.note || (ac?.note || ac?.xkTextNote || ''), push.time || (ac?.time || ''));
    added++;
  });
  if (!added) return { ok: false, msg: '导入完成：没有新增课程（均已存在）' };
  persistSoon();
  refreshCoverage();
  return { ok: true, msg: '已导入 ' + added + ' 门课程到草稿「' + d.name + '」' };
}

export function exportText(draft: Draft): string {
  return JSON.stringify({
    v: 1,
    name: draft.name,
    courses: draft.courses.map(c => ({
      code: c.code,
      seq: c.seq,
      name: c.name,
      teacher: c.teacher,
      time: c.time,
      credits: c.credits,
      flag: c.flag,
      zy: c.zy,
      zyPri: c.zyPri === true,
      baseFlag: c.baseFlag,
      queued: c.queued === true,
    })),
  });
}

export async function copyExport(draft: Draft): Promise<void> {
  const json = exportText(draft);
  // content script 常无 clipboardWrite 权限（navigator.clipboard === undefined）——
  // 可用性探测 + execCommand 降级 + 手动复制弹窗兜底，任何路径都有可见反馈
  // （上游 #36-1 同款；旧版两路全败仍 toast 假成功）
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(json);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = json;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch {
      ok = false;
    }
  }
  if (ok) {
    showToast(true, '「' + draft.name + '」已复制到剪贴板，可分享给他人');
    return;
  }
  await manualCopyDialog('手动复制「' + draft.name + '」', json);
}

/** 提交选课（差量对齐）：与已选重合课不动，只退多余、选新增 */
export async function promote(draft: Draft): Promise<void> {
  if (draftStore.promoting) {
    showToast(false, '提交进行中，请稍候…');
    return;
  }
  draftStore.promoting = true;
  try {
    if (!draft.courses.length) {
      showToast(false, '草稿「' + draft.name + '」没有课程');
      return;
    }
    const current = await fetchSelectedCourses({ SEM: session.SEM, BASE: session.BASE, isZhjwxk: session.isZhjwxk, isZhjw: session.isZhjw, isWebvpn: session.isWebvpn });
    const queuedKeys = new Set(session.candidateCourses.map(c => keyOf(c.code, c.seq)));
    // 候选表可信（队列阶段且本轮权威取得，含合法空表）→ 才清理陈旧 queued 标记/过滤差量；
    // 拉取失败（ok=false）时保守保留，避免误提交仍排队的课
    const candTrusted = session.isQueuePhase && session.candidateFetchOk;
    // 陈旧 queued 标记清理：
    // ① 非队列阶段（正选/浏览）候补队列本就不存在 → 全部标记定义失效，直接清空，避免行被差量永久跳过；
    // ② 队列阶段且候选表可信（本轮权威取得，含合法空表）→ 清掉已退队/转正的行；拉取失败保守保留。
    let queuedStale = false;
    if (!session.isQueuePhase) {
      draft.courses.forEach(c => {
        if (c.queued) {
          c.queued = undefined;
          queuedStale = true;
        }
      });
    } else if (session.candidateFetchOk) {
      draft.courses.forEach(c => {
        if (c.queued && !queuedKeys.has(keyOf(c.code, c.seq))) {
          c.queued = undefined;
          queuedStale = true;
        }
      });
    }
    if (queuedStale) persistSoon();
    const { kept, toDrop, toAdd: rawToAdd, priHeld } = draftDiff(current, draft.courses);
    // 候补（排队中）课程不重复提交：queued=true 行已在 draftDiff 内跳过，此处再按实时候选表兜底
    // （手动加入草稿的排队课可能无 queued 标记）
    const candFiltered = candTrusted ? rawToAdd.filter(c => !queuedKeys.has(keyOf(c.code, c.seq))) : rawToAdd;
    const queuedSkipped = rawToAdd.length - candFiltered.length;
    // 优先志愿行不按数值志愿提交（教务侧目标档未知，差量已在 draftDiff 内跳过；此处兜底不猜）
    const toAdd = candFiltered.filter(c => !c.zyPri);
    const priNote = priHeld ? '（优先志愿 ' + priHeld + ' 门差异未调整：教务侧优先档无对应数值志愿）' : '';
    if (!toDrop.length && !toAdd.length) {
      const same = queuedSkipped ? '课表「' + draft.name + '」与当前已选一致（候补 ' + queuedSkipped + ' 门不重复提交）' : '课表「' + draft.name + '」与当前已选一致，无需提交';
      showToast(true, same + priNote);
      return;
    }
    const ok = await confirmDialog(
      '提交「' + draft.name + '」？',
      '保留重合 ' + kept.length + ' 门 · 退选 ' + toDrop.length + ' 门 · 新选 ' + toAdd.length + ' 门' + (queuedSkipped ? '（候补 ' + queuedSkipped + ' 门不重复提交）' : '') + (priNote || '') + '。',
      false,
    );
    if (!ok) return;
    const ctx = { SEM: session.SEM, BASE: session.BASE, isZhjwxk: session.isZhjwxk, isZhjw: session.isZhjw, isWebvpn: session.isWebvpn };
    // 顺序铁律：先选后退（上游 v2.1.1 差分提交同款）——无冲突差量下最坏回到提交前
    // 原状可重试，永不出现半张课表。旧版先退后选：退课中断时课已永久丢失。
    // 边界：若新增课与待退课时间/志愿名额冲突，新增可能被拒→整单中止且未退，
    // 用户调整草稿后重试即可（不产生半张课表，仍是安全侧）。
    for (let i = 0; i < toAdd.length; i++) {
      const c = toAdd[i]!;
      showToast(false, '新选差量 ' + (i + 1) + '/' + toAdd.length + ': ' + c.name);
      const r = await submitCourse(ctx, c.code, c.seq, c.zy || 3, c.flag || 'bx');
      if (!r.ok) {
        await refreshSelectedNoModal();
        showToast(false, '提交中断：新选「' + c.name + '」未生效 — ' + (r.msg || '未知错误') + '（此前已选 ' + i + ' 门，尚未开始退课），请刷新核对后重试');
        return;
      }
      await new Promise(r2 => setTimeout(r2, 2000));
    }
    for (let i = 0; i < toDrop.length; i++) {
      showToast(false, '退选差量 ' + (i + 1) + '/' + toDrop.length + ': ' + toDrop[i]!.name);
      const isQueue = session.candidateCourses.some(c => keyOf(c.code, c.seq) === keyOf(toDrop[i]!.code, toDrop[i]!.seq));
      const r = await dropCourse(ctx, toDrop[i]!.code, toDrop[i]!.seq, isQueue);
      if (!r.ok) {
        await refreshSelectedNoModal();
        showToast(false, '提交中断：退选「' + toDrop[i]!.name + '」失败 — ' + (r.msg || '未知错误') + '（新课已选 ' + toAdd.length + ' 门、已退 ' + i + ' 门），请刷新核对后重试');
        return;
      }
      await new Promise(r2 => setTimeout(r2, 1000));
    }
    await refreshSelectedNoModal();
    showToast(true, '课表「' + draft.name + '」已提交：新选 ' + toAdd.length + ' · 退选 ' + toDrop.length + ' · 保留 ' + kept.length);
  } catch (e) {
    showToast(false, '提交出错: ' + (e instanceof Error ? e.message : String(e)));
  } finally {
    draftStore.promoting = false;
  }
}

async function refreshSelectedNoModal() {
  await refreshSelected(false).catch(() => {});
}

/** 草稿行 flag 合法性修复（载入时） */
export function repairCourseFlag(c: DraftCourse): Flag {
  const bf = c.baseFlag || 'rx';
  const allowed = allowedFlags(bf);
  if (!allowed.includes(c.flag)) {
    c.flag = allowed[0]!;
    persistSoon();
  }
  return c.flag;
}

