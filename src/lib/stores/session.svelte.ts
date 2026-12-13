// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 会话状态：池 / 已选 / 候补 / 课余量 / 培养方案 / 手动占用
// 纯状态 + 刷新/动作接线；启动编排在 launch.svelte.ts、志愿号解析在
// zy.svelte.ts、元数据回填在 backfill.svelte.ts（B3 拆解）。
// ═══════════════════════════════════════════════════════════════
import type { Course, Ctx, DraftCourse, ManualEvent, PlanCourse, QueueDatum } from '../domain/types';
import { TAG } from '../core/constants';
import { keyOf } from '../core/utils';
import { K, store } from '../storage/store';
import { makeKnoteRemember, type KnoteMap } from '../storage/knote';
import { ensureSiteIdentity } from '../site/webvpn';
import { fetchPageRaw, setWebvpnReenter } from '../net/http';
import { isSsoLoginHtml, isXkDeadHtml } from '../api/search';
import {
  applyLevelMap,
  fetchCandidateCourses,
  fetchCourseDetail,
  fetchLevelTable,
  fetchQueueData,
  fetchSelectedCoursesDetailed,
} from '../api/records';
import { applyVolunteer } from '../api/volunteers';
import { dropCourse, submitCourse, changeVolunteer } from '../api/write';
import { attachScores } from '../api/scores';
import { buildPreviewSpans, type PreviewSpan } from '../domain/conflict';
import { occupancyKey, occupancyOf } from '../domain/occupancy';
import { slotDisplayName } from '../domain/time';
import { markCandidates, mergePoolRows, applyQueueToPool, mergeCandidateRows } from '../domain/pool';
import { checkPlanCoverage } from '../domain/plancov';
import { type LevelInfo } from '../domain/zy';
import { showToast, showXkResult } from './toast.svelte.ts';
import { confirmDialog } from './modal.svelte.ts';
import { vol, volCachePersist, volNewDepts, volNeedsDeptRetry, scheduleVolFetch, fetchVolForPool, type VolApplyCtx } from './volunteer.svelte.ts';
import { resolveCourseZy } from './zy.svelte.ts';
import { backfillCandidateMeta } from './backfill.svelte.ts';
import { emitServerRowsMerged, emitSelectedChanged, fgBusy } from './bus.svelte.ts';
import { tbAttach } from '../reviews/reviews';

export type { LevelInfo };

export const session = $state({
  open: false,
  launching: false,
  SEM: '',
  BASE: '',
  isZhjwxk: false,
  isZhjw: false,
  isWebvpn: false,
  allCourses: [] as Course[],
  candidateCourses: [] as Course[],
  /** 本轮候补名单是否权威取得（fetchCandidateCourses.ok）：决定草稿排队标记清理与提交过滤可否信任 */
  candidateFetchOk: false,
  levelMap: {} as Record<string, LevelInfo>,
  planData: [] as PlanCourse[],
  queueDataMap: {} as Record<string, QueueDatum>,
  isQueuePhase: false,
  knote: {} as KnoteMap,
  manualEvents: [] as ManualEvent[],
  /** 按课班记忆「我符合优先」（keyOf → boolean）：只切概率展示口径，不参与提交 */
  priorityMine: {} as Record<string, boolean>,
  fetchWarn: '',
  upcomingSync: 0,
});

export const knoteRemember = makeKnoteRemember(() => session.knote);

export function ctx(): Ctx {
  return { SEM: session.SEM, BASE: session.BASE, isZhjwxk: session.isZhjwxk, isZhjw: session.isZhjw, isWebvpn: session.isWebvpn };
}

function vctx(): VolApplyCtx & Ctx {
  return { allCourses: session.allCourses, searchRows: null, sem: session.SEM, ...ctx() };
}

/** 已选 + 候补（非重复）预览行 —— 去重按 keyOf（课序前导零归一；旧版原始字符串
 *  比较让 '01'/'1' 同课班混入两行，课表预览出现两个相同块） */
export function selectedPreviewRows(): Course[] {
  const sel = session.allCourses.filter(c => c.selected);
  const seen = new Set(sel.map(c => keyOf(c.code, c.seq)));
  const cand = session.candidateCourses.filter(cc => !seen.has(keyOf(cc.code, cc.seq)));
  return sel.concat(cand);
}

/** 预览冲突时段表（已选/候补行 + 自定义占用）——全列表共用一份：
 *  卡片冲突徽章与搜索「冲突」筛选同源，避免每卡各自 buildPreviewSpans。
 *  响应式：读 $state，组件以 $derived.by(() => previewConflictSpans()) 包裹。 */
export function previewConflictSpans(): PreviewSpan[] {
  return buildPreviewSpans(selectedPreviewRows(), session.manualEvents);
}

/** 培养方案覆盖（正选 + 全部草稿）——launch 完成后（bus onLaunchDone）与草稿/已选变更时重算。
 *  历史缺陷：曾用普通 let 导出（非响应式），且首开时 loadDrafts 先于 launch、池为空漏算，
 *  卡片「等待加载」直到返回原系统再开启（重开时池非空、挂载前恰好算好）才出现。 */
export const planCov = $state({ rows: [] as ReturnType<typeof checkPlanCoverage> });
export function refreshPlanCoverage(drafts: DraftCourse[][]): void {
  planCov.rows = checkPlanCoverage(session.planData, session.allCourses, drafts);
}

// ─── 站点识别（boot 时调用一次） ───────────────────────────────

export async function bootSite(): Promise<void> {
  const id = await ensureSiteIdentity(location);
  session.SEM = (location.pathname.match(/p_xnxq=([^&]+)/) || ['', ''])[1]!;
  session.BASE = id.BASE;
  session.isZhjwxk = id.isZhjwxk;
  session.isZhjw = id.isZhjw;
  session.isWebvpn = id.isWebvpn;
  setWebvpnReenter(reenterXkRoot);
}

/** WebVPN 票据自愈：重进一次教务入口根（BASE）换票（wengine_vpn_ticket 过期而
 *  主会话活着的实录修法，上游 v2.0.1 同款）。入口根也是死页 = 主会话真死，如实返回。 */
async function reenterXkRoot(): Promise<boolean> {
  try {
    const html = await fetchPageRaw(session.BASE + '/');
    // SSO 登录页也算「入口根已死」：换票救不了（主会话真没了），不再白跑重进
    const ok = !isXkDeadHtml(html) && !isSsoLoginHtml(html);
    console.log(TAG, 'webvpn 重进入口换票:', ok ? '成功，重试原请求' : '入口根也是死页，主会话真死，需重新登录');
    return ok;
  } catch (e) {
    console.warn(TAG, 'webvpn 重进入口失败:', e);
    return false;
  }
}

// ─── 已选 / 候补 / 志愿刷新 ───────────────────────────────────

/** 刷新已选/候补/余量（选退课后的校准正源）。
 *  withModal 默认 true（v2 语义）——但当前所有调用点都显式传 false：提交动作后的校准时
 *  不打扰（confirmed 缓存命中本就零弹窗），缺志愿号的补问统一由 launch 后台尾部
 *  `resolveZyMissing`（zy.svelte.ts，withModal=true）负责，避免动作后多次弹窗。 */
export async function refreshSelected(withModal = true): Promise<void> {
  const fetched = await fetchSelectedCoursesDetailed(ctx());
  const selected = fetched.rows;
  // 异常空页（会话失效/解析失败）不是「用户没选课」：保留现有已选，别把卡片洗成未选。
  // 这是写 API 轮询可信的前置——失败刷新若洗空，假失败会连带丢展示状态。
  if (!selected.length && !fetched.ok && session.allCourses.some(c => c.selected)) {
    console.warn(TAG, 'refreshSelected: 已选页异常且无行 → 保留现有已选（不洗空）');
    return;
  }
  const selMap: Record<string, Course> = {};
  selected.forEach(s => {
    selMap[keyOf(s.code, s.seq)] = s;
  });
  session.levelMap = await fetchLevelTable(ctx()).catch(() => session.levelMap || {});
  applyLevelMap(session.allCourses, session.levelMap, session.planData);
  await resolveCourseZy(session.allCourses, selMap, ctx(), { withModal, isQueuePhase: session.isQueuePhase }).catch(() => {});
  try {
    const cr = await fetchCandidateCourses(ctx());
    session.candidateCourses = cr.rows;
    session.candidateFetchOk = cr.ok;
  } catch {
    /* 保持现有候补数据不变；标记置不可信，避免 promote 依据过期名单 */
    session.candidateFetchOk = false;
  }
  markCandidates(session.allCourses, session.candidateCourses);
  try {
    const qResult = await fetchQueueData(ctx(), session.allCourses);
    session.queueDataMap = qResult.map;
    session.isQueuePhase = qResult.phase;
    if (session.isQueuePhase) {
      applyQueueToPool(session.allCourses, session.queueDataMap);
    } else if (Object.keys(vol.map).length) {
      applyVolunteer(session.allCourses, vol.map);
    }
  } catch {
    /* 保持现有余量数据 */
  }
  emitSelectedChanged();
}

/** 检查点同步：队列 + 候补 + 余量 + 志愿（fire-and-forget 完成后再回渲） */
export async function syncQueueAndVol(): Promise<void> {
  const qResult = await fetchQueueData(ctx(), session.allCourses);
  session.queueDataMap = qResult.map;
  session.isQueuePhase = qResult.phase;
  const cr = await fetchCandidateCourses(ctx());
  session.candidateCourses = cr.rows;
  session.candidateFetchOk = cr.ok;
  // 检查点同步（定时器触发）：候补回填过前台闸门，避免与浏览翻页并发 kkxxSearch
  if (session.candidateCourses.length) await backfillCandidateMeta(ctx(), session.candidateCourses, fgBusy).catch(() => {});
  markCandidates(session.allCourses, session.candidateCourses);
  mergeCandidateRows(session.allCourses, session.candidateCourses);
  applyQueueToPool(session.allCourses, session.queueDataMap);
  if (!session.isQueuePhase) {
    void (async () => {
      try {
        const vctxAll: VolApplyCtx & Ctx = { allCourses: session.allCourses, searchRows: null, sem: session.SEM, ...ctx() };
        await fetchVolForPool(vctxAll, session.allCourses, false);
        volCachePersist(session.SEM);
      } catch (e) {
        console.warn(TAG, 'volunteer sync:', e);
      }
    })();
  }
}

// ─── 选退课代理（供组件调用；随后刷新会话） ────────────────────

export async function doSubmitCourse(code: string, seq: string, zy: number, flag: string): Promise<{ ok: boolean; msg: string }> {
  const res = await submitCourse(ctx(), code, seq, zy, (flag as never) ?? 'bx');
  if (res.ok) await refreshSelected(false);
  else await refreshSelected(false).catch(() => {});
  return { ok: res.ok, msg: res.msg };
}

/** 退选/退队当日本地摘牌（上游 #36-5 同款）：不等网络往返，立即清池行选中态 +
 *  剔出候补列表；后台 refreshSelected 兜底校准（失败保持已摘牌，下次手动刷新自愈）。 */
function applyLocalRemoval(code: string, seq: string): void {
  const k = keyOf(code, seq);
  const row = session.allCourses.find(c => keyOf(c.code, c.seq) === k);
  if (row) {
    row.selected = false;
    row.isCandidate = false;
    row.zy = 0;
    row.zyPri = undefined; // 优先档标记随退选一并摘牌（否则池行残留优先声明）
    row.queue = '';
  }
  session.candidateCourses = session.candidateCourses.filter(c => keyOf(c.code, c.seq) !== k);
  emitSelectedChanged();
}

export async function doDropCourse(code: string, seq: string): Promise<{ ok: boolean; msg: string }> {
  const isQueue = session.candidateCourses.some(c => keyOf(c.code, c.seq) === keyOf(code, seq));
  const res = await dropCourse(ctx(), code, seq, isQueue);
  if (res.ok) applyLocalRemoval(code, seq);
  // 无论成败都校准（轮询假失败时本地池/标记同样要收敛）：提示语仍按 res.ok，只让状态一致
  await refreshSelected(false).catch(() => {});
  return { ok: res.ok, msg: res.msg };
}

// ─── 单课动作互斥（同一课班在途动作拒绝重入）────────────────────

/** 在途单课动作键（组件据此禁用按钮）：候选队列/课表预览历史上没有守卫，
 *  连点会并发提交同一课班的退选/退队（双提交窗口） */
export const courseActionBusy = $state({ keys: [] as string[] });

export function isCourseActionBusy(code: string, seq: string): boolean {
  return courseActionBusy.keys.includes(keyOf(code, seq));
}

/** 志愿调整（已选课 ▲/▼）：键级互斥（连点不并发提交）+ 无论成败都回读已选。
 *  失败也可能是「假失败」（响应判不出但服务端已改），成功也必须让卡片离开旧档位；
 *  成功文案带「第X志愿 → 第Y志愿」，失败透传 observed/原因。 */
export async function doChangeVolunteer(code: string, seq: string, targetZy: number): Promise<{ ok: boolean; msg: string }> {
  const k = keyOf(code, seq);
  if (courseActionBusy.keys.includes(k)) return { ok: false, msg: '上一次志愿调整还在确认中，请稍候' };
  courseActionBusy.keys = [...courseActionBusy.keys, k];
  try {
    const row = session.allCourses.find(c => keyOf(c.code, c.seq) === k);
    const prevZy = Number(row?.zy) || 0;
    const fromZy = row && !row.zyPri && prevZy > 0 ? prevZy : 0;
    const res = await changeVolunteer(ctx(), code, seq, targetZy);
    // 无论 ok/失败都校准（轮询 + 已选回读是唯一权威口径；异常空页时 refreshSelected 会保留旧数据）
    await refreshSelected(false).catch(() => {});
    if (!res.ok) return { ok: false, msg: res.msg };
    return { ok: true, msg: fromZy > 0 && fromZy !== targetZy ? `第${fromZy}志愿 → 第${targetZy}志愿` : `志愿已调整为第${targetZy}志愿` };
  } finally {
    courseActionBusy.keys = courseActionBusy.keys.filter(x => x !== k);
  }
}

/** 退选/退队流程（确认文案 + 互斥 + 结果 toast）：课程卡 / 候选队列 / 课表预览共用
 *  是否候补按当时名单判定（单一口径），调用方只需给课班与展示名。
 *  互斥键在确认弹窗之前登记（覆盖「确认 → 提交」全程）：连点不会叠出第二个弹窗，
 *  也不会让首问的 promise 悬空（后问会覆盖 modal.cur） */
export async function dropCourseFlow(code: string, seq: string, name?: string): Promise<void> {
  const k = keyOf(code, seq);
  if (courseActionBusy.keys.includes(k)) return;
  courseActionBusy.keys = [...courseActionBusy.keys, k];
  try {
    const isQueue = session.candidateCourses.some(c => keyOf(c.code, c.seq) === k);
    const label = name || code;
    const ok = await confirmDialog(
      isQueue ? `退出候补队列「${label}」？` : `退选「${label}」？`,
      isQueue ? '候补位次将丢失，重新排队需等待。' : '教务确认后生效。',
    );
    if (!ok) return;
    const res = await doDropCourse(code, seq);
    showToast(res.ok, res.msg);
  } finally {
    courseActionBusy.keys = courseActionBusy.keys.filter(x => x !== k);
  }
}

// ─── 课程行合并（搜索/回填行 → 会话池）────────────────────────

/** 合并服务端搜索行（code_seq 去重；回填缺失字段；借用已选/候补时间）
 *  合并策略全在 domain/pool.mergePoolRows（纯函数、可测），此处只做副作用接线 */
export function mergeRows(rows: Course[]): number {
  if (!rows || !rows.length) return 0;
  const { added, filled } = mergePoolRows(session.allCourses, rows, r =>
    knoteRemember(r.code, r.seq, r.note || r.xkTextNote || '', r.time || ''),
  );
  // 每次合并都补挂（校评 + 社区评价）：重复行（added=0）的展示对象是本次新解析的行，
  // 不挂会让搜索结果的徽章丢失（刷新首搜显示、再搜消失）；未就绪时空转，下次合并自愈
  attachScores(rows);
  tbAttach(rows);
  applyLevelMap(rows, session.levelMap, session.planData);
  if (rows.length) {
    const wa = rows.filter(r => r.attr).length;
    console.log(TAG, 'server rows 属性: ' + wa + '/' + rows.length + ' | 样例: ' + rows.slice(0, 3).map(r => keyOf(r.code, r.seq) + '→' + (r.attr || '空')).join(' , '));
  }
  if (!session.isQueuePhase) {
    if (Object.keys(vol.map).length) applyVolunteer(rows, vol.map);
    const newDepts = volNewDepts(rows);
    if (newDepts.length || volNeedsDeptRetry(rows)) {
      scheduleVolFetch(vctx(), rows, newDepts);
    }
  }
  emitServerRowsMerged(rows, filled);
  return added;
}

// ─── 手动占用 ─────────────────────────────────────────────────

export async function addManualEvent(name: string, day: number, begin: string, end: string): Promise<void> {
  const now = Date.now();
  session.manualEvents.push({ id: now, name, code: 'manual-' + now, seq: '0', day, begin, end, time: '', manual: true, credits: 0 });
  // $state Proxy 不能直传 storage（序列化失败会静默丢持久化）——与全库惯例一致先深拷贝
  try {
    await store.set(K.manualEvents, JSON.parse(JSON.stringify(session.manualEvents)));
  } catch (e) {
    showXkResult({ ok: false, msg: '占用保存失败（重启后将丢失）：' + ((e as Error).message || String(e)) });
    return;
  }
  showXkResult({ ok: true, msg: `已添加「${name}」（周${'一二三四五六日'[day - 1]} ${begin}-${end}）` });
}

/** 草稿行「占用」芯片：把该课时间登记为自定义占用（再点一次取消）。
 *  已选课不登记（时间已在课表）；排队中的课仍可占用（尚未占住时间）。
 *  按课程时间串的周次登记——1-8 周的课不会误占 9-16 周；同一课重复登记不叠加。 */
export async function toggleDraftOccupancy(course: DraftCourse): Promise<void> {
  const key = keyOf(course.code, course.seq);
  // ① 已有派生占用 → 整课取消（一次存储写）
  const mine = session.manualEvents.filter(e => e.sourceKey === key);
  if (mine.length) {
    session.manualEvents = session.manualEvents.filter(e => e.sourceKey !== key);
    try {
      await store.set(K.manualEvents, JSON.parse(JSON.stringify(session.manualEvents)));
    } catch (e) {
      showXkResult({ ok: false, msg: '占用取消失败（重启后会恢复）：' + ((e as Error).message || String(e)) });
      return;
    }
    showXkResult({ ok: true, msg: `已取消「${course.name}」的占用（${mine.length} 段）` });
    return;
  }
  // ② 未占用 → 由课程时间生成占用段（无大节/无钟点 → 无法登记）
  const segs = occupancyOf(course);
  if (!segs.length) {
    showToast(false, `「${course.name}」没有可解析的上课时间，无法设为占用`);
    return;
  }
  const taken = new Set(session.manualEvents.map(e => occupancyKey(e)));
  const fresh = segs.filter(d => !taken.has(occupancyKey({ sourceKey: key, day: d.day, begin: d.begin, end: d.end, week: d.week })));
  if (!fresh.length) {
    showToast(false, '该课时间已被占用');
    return;
  }
  // ③ id 单调防撞：Date.now() 起步，已存在（含本次新生成）则 ++——同 ms 连点/多段不撞
  const used = new Set(session.manualEvents.map(e => String(e.id)));
  const nextId = (): number => {
    let id = Date.now();
    while (used.has(String(id))) id++;
    used.add(String(id));
    return id;
  };
  const pushed: ManualEvent[] = fresh.map(d => {
    const id = nextId();
    return { id, name: course.name, code: 'manual-' + id, seq: '0', day: d.day, begin: d.begin, end: d.end, week: d.week, time: '', manual: true, credits: 0, sourceKey: key };
  });
  session.manualEvents = session.manualEvents.concat(pushed);
  try {
    await store.set(K.manualEvents, JSON.parse(JSON.stringify(session.manualEvents)));
  } catch (e) {
    // 保存失败：回滚刚 push 的条目（不留「界面上有、重启就丢」的假占用）
    const ids = new Set(pushed.map(p => String(p.id)));
    session.manualEvents = session.manualEvents.filter(e => !ids.has(String(e.id)));
    showXkResult({ ok: false, msg: '占用保存失败（重启后将丢失）：' + ((e as Error).message || String(e)) });
    return;
  }
  if (fresh.length === 1) {
    const d = fresh[0]!;
    const wk = d.week && d.week !== '全周' ? '（' + d.week + '）' : '';
    showToast(true, `已设为占用：「${course.name}」· 周${'一二三四五六日'[d.day - 1]} ${slotDisplayName(d.when)} ${d.begin}–${d.end}${wk}`);
  } else {
    showToast(true, `已设为占用：「${course.name}」· 共 ${fresh.length} 段`);
  }
}

export async function removeManualEvent(id: number): Promise<void> {
  const idx = session.manualEvents.findIndex(e => String(e.id) === String(id));
  if (idx < 0) return;
  const name = session.manualEvents[idx]!.name;
  session.manualEvents.splice(idx, 1);
  try {
    await store.set(K.manualEvents, JSON.parse(JSON.stringify(session.manualEvents)));
  } catch (e) {
    showXkResult({ ok: false, msg: '占用删除保存失败（重启后或恢复）：' + ((e as Error).message || String(e)) });
    return;
  }
  showXkResult({ ok: true, msg: '已删除「' + name + '」' });
}

// ─── 优先记忆（按课班「我符合优先」）──────────────────────────

/** 切换某课班「我符合优先」：先写内存（UI 立即响应），再深拷贝持久化。
 *  只改概率展示口径，不参与选课提交；保存失败保留内存态并提示（重启后丢失，
 *  与 manualEvents 同款：不做静默回滚，避免开关在用户手里跳回去）。 */
export async function setPriorityMine(key: string, on: boolean): Promise<void> {
  session.priorityMine = { ...session.priorityMine, [key]: on };
  try {
    await store.set(K.priorityMine, JSON.parse(JSON.stringify(session.priorityMine)));
  } catch (e) {
    showXkResult({ ok: false, msg: '优先标记保存失败（重启后将丢失）：' + ((e as Error).message || String(e)) });
  }
}

export async function fetchDetail(teacherId: string, code: string): Promise<Record<string, string> | null> {
  return fetchCourseDetail(ctx(), teacherId, code);
}
