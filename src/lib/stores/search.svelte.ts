/* eslint-disable */
// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 搜索/筛选状态（随时查询：服务端风暴护栏 + 本地叠加筛选）
// 说明：模块内不直接导出 $derived（编译器禁止）——派生值以纯函数导出，
// 由组件以 $derived.by(() => fn()) 包裹获得响应式。
// ═══════════════════════════════════════════════════════════════
import { PAGE_SIZE, TAG } from '../core/constants';
import { isAbortError, keyOf, lc, normSeq } from '../core/utils';
import { K, store } from '../storage/store';
import { serverSearch, serverSearchStorm, isCodeLike, type SearchOpts } from '../api/search';
import type { Course, ServerSearchResult } from '../domain/types';
import { isSportsCourse } from '../domain/flags';
import { markRows } from '../domain/marks';
import { findJumpTarget } from '../domain/jump';
import { conflictsWithPreview } from '../domain/conflict';
import { tongshiGroupOf } from '../domain/tongshi';
import { mergeRows, previewConflictSpans, session } from './session.svelte.ts';
import { onLaunchDone, onSelectedChanged, withForeground } from './bus.svelte.ts';

export const search = $state({
  q: '',
  chip: 'all',
  server: {
    day: '',
    period: '',
    grade: '',
    tongshi: '',
    feature: '',
    bksrem: '',
    yjsrem: '',
  },
  local: {
    conflict: '',
    credits: '',
    reviews: '',
    sort: '',
    xknote: '',
  },
  uiPage: 1,
  browsePage: 1,
  rows: null as Course[] | null,
  totalPages: 0,
  totalRows: 0,
  incomplete: false,
  error: '',
  loadingAll: false,
  searching: false,
  serverSig: '' as string,
  optsSnapshot: null as SearchOpts | null,
  browseHasMore: false,
  browseRestore: null as null | { page: number; rows: Course[] | null; totalPages: number; totalRows: number; browseHasMore: boolean },
  jumpCode: '',
  jumpSeq: '',
  jumpTeacher: '',
  /** 跳转代数：每次 jumpTo++，在途的 highlightJumpTarget 据此作废（不得清新意图/写旧命中） */
  jumpNonce: 0,
  lastHit: { code: '', seq: '' },
  scrollSeq: 0,
  loadAllNonce: 0,
  /** 筛选栏展开态（会话级持久；组件不直连 storage） */
  filtersOpen: true,
});

/** 筛选栏展开态：启动读取一次（失败保持默认展开） */
export function loadFiltersOpen(): void {
  store
    .get<boolean>(K.filtersOpen)
    .then(v => {
      search.filtersOpen = !!v;
    })
    .catch(() => {});
}

export function setFiltersOpen(open: boolean): void {
  search.filtersOpen = open;
  void store.set(K.filtersOpen, open).catch(() => {});
}

export function hasText(): boolean {
  return search.q.trim().length > 0;
}

// 启动完成 → 浏览模式（无关键词）自动发起首查（旧版 launch 尾 filterCourses 语义）
onLaunchDone(() => {
  if (search.chip === 'all' && !search.q.trim()) scheduleServerQuery(true);
});

// 已选/候补变更 → 重标展示行（含浏览页快照）：列表渲染的是 search.rows 副本，
// 旧版只在服务端查询落地时重标，退课后没人重跑 → 卡片仍显示「已选」。模块顶层
// 注册一次即可（每次查询重复注册会叠出多个钩子）。applyMarks 只写标记、不 emit。
onSelectedChanged(() => {
  if (search.rows) applyMarks(search.rows);
  const rb = search.browseRestore;
  if (rb?.rows) applyMarks(rb.rows);
});

export function buildSearchOpts(): SearchOpts {
  const rawQ = search.q.trim();
  const codeLike = isCodeLike(rawQ);
  const s = search.server;
  return {
    kch: codeLike ? rawQ.split(/[-–]/)[0]!.trim() : '',
    kcm: codeLike ? '' : rawQ,
    weekday: s.day || '',
    section: s.period || '',
    grade: s.grade || '',
    rxklxm: s.tongshi || '',
    kctsm: s.feature || '',
    onlyAvailable: s.bksrem === '>0' || search.chip === 'available',
    gradAvail: s.yjsrem === '>0',
  };
}

function serverSig(): string {
  const s = search.server;
  return JSON.stringify([search.q.trim(), session.SEM, search.browsePage, s.tongshi, s.feature, s.grade, s.bksrem, s.yjsrem, s.day, s.period]);
}

/** 异常页文案：SSO 注销（换票救不了，需重新登录 WebVPN）区别于会话死页（可自愈） */
function pageError(res: ServerSearchResult): string {
  if (res.pageKind === 'sso') return '统一认证已注销——请重新登录 WebVPN 后刷新；若在校园网内可直接访问 jwweb 而不走 WebVPN';
  if (res.pageKind === 'unknown')
    return '教务返回异常页' + (res.htmlHead ? '（' + String(res.htmlHead).slice(0, 80) + '…）' : '') + '——WebVPN/教务会话可能已失效，请退出重新登录';
  return '';
}

const localChip = (c: string) => c === 'selected' || c === 'queue' || c === 'required' || c === 'elective' || c === 'sports';
const noQChip = (c: string) => c === 'selected' || c === 'queue';

function entryMatchesQ(c: Course, q: string): boolean {
  if (!q) return true;
  return lc(c.name).includes(q) || lc(c.code).includes(q) || lc(c.teacher).includes(q);
}

function computeDisplayed(): Course[] {
  const f = search.chip;
  let list: Course[];
  if (localChip(f)) {
    list = session.allCourses;
    if (f === 'selected') {
      const seen = new Set<string>();
      const candKeys = new Set(session.candidateCourses.map(c => keyOf(c.code, c.seq)));
      list = list.filter(c => {
        if (!c.selected && !c.isCandidate && !candKeys.has(keyOf(c.code, c.seq))) return false;
        const k = keyOf(c.code, c.seq);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    } else if (f === 'queue') {
      const qKeys = new Set(session.candidateCourses.map(c => keyOf(c.code, c.seq)));
      list = list.filter(c => qKeys.has(keyOf(c.code, c.seq)));
    }
  } else {
    list = search.rows || [];
  }
  const q = search.q.toLowerCase();
  if (q && !noQChip(f)) list = list.filter(c => entryMatchesQ(c, q));
  if (f === 'available') list = list.filter(c => c.available);
  else if (f === 'required') list = list.filter(c => c.attr === '必修' || c.typeLabel === '必修');
  else if (f === 'elective') list = list.filter(c => c.attr === '限选' || c.typeLabel === '限选');
  else if (f === 'sports') list = list.filter(c => isSportsCourse(c));
  const cf = search.local.credits;
  if (cf) {
    if (cf === '5+') list = list.filter(c => (c.credits || 0) >= 5);
    else list = list.filter(c => c.credits === parseInt(cf));
  }
  const df = search.server.day;
  const pf = search.server.period;
  if (df || pf) {
    const bothRe = df && pf ? new RegExp(df + '-' + pf + '\\(') : null;
    const dayRe = df ? new RegExp(df + '-\\d') : null;
    const periodRe = pf ? new RegExp('\\d+-' + pf + '\\(') : null;
    list = list.filter(c => {
      if (!c.time) return false;
      if (bothRe) return bothRe.test(c.time);
      if (dayRe) return dayRe.test(c.time);
      return periodRe!.test(c.time);
    });
  }
  const cf2 = search.local.conflict;
  if (cf2) {
    const spans = previewConflictSpans();
    list = list.filter(c => {
      const conflicts = conflictsWithPreview(c, spans);
      return cf2 === 'noconflict' ? conflicts.length === 0 : conflicts.length > 0;
    });
  }
  const tsVal = search.server.tongshi;
  // 通识课组：原值是 TS 代码或中文全称，识别口径统一走 domain/tongshi（卡片标签同源）
  if (tsVal) list = list.filter(c => tongshiGroupOf(c.tongshiGroup)?.key === tsVal);
  const featVal = search.server.feature;
  if (featVal) list = list.filter(c => (c.courseFeature || '').includes(featVal));
  const gradeVal = search.server.grade;
  if (gradeVal) list = list.filter(c => (c.grade || '').includes(gradeVal));
  const bksVal = search.server.bksrem;
  if (bksVal === '>0') list = list.filter(c => (c.remaining || 0) > 0);
  const yjsVal = search.server.yjsrem;
  if (yjsVal === '>0') list = list.filter(c => (c.gradRemaining || 0) > 0);
  const xkNote = search.local.xknote.trim().toLowerCase();
  if (xkNote) list = list.filter(c => lc(c.xkTextNote).includes(xkNote));
  const rv = search.local.reviews;
  if (rv) {
    list = list.filter(c => {
      const t = c._tbRef;
      if (!t || !t.count) return false;
      if (rv === 'has') return true;
      if (rv === 'cnt5') return t.count >= 5;
      if (rv === 'r45') return t.avg >= 4.5;
      if (rv === 'r40') return t.avg >= 4;
      if (rv === 'low') return t.avg <= 3;
      return true;
    });
  }
  const sortBy = search.local.sort;
  if (sortBy && list.length > 1) {
    list = list.slice().sort((a, b) => {
      const ta = a._tbRef && a._tbRef.count ? a._tbRef : null;
      const tb = b._tbRef && b._tbRef.count ? b._tbRef : null;
      const av = ta ? ta.avg : null;
      const bv = tb ? tb.avg : null;
      const ca = ta ? ta.count : -1;
      const cb = tb ? tb.count : -1;
      if (sortBy === 'rate_desc') return bv == null ? -1 : av == null ? 1 : bv - av || cb - ca;
      if (sortBy === 'rate_asc') return bv == null ? 1 : av == null ? -1 : av - bv || ca - cb;
      if (sortBy === 'cnt_desc') return cb - ca;
      return 0;
    });
  }
  return list;
}

export function isSearchMode(): boolean {
  const so = buildSearchOpts();
  return !localChip(search.chip) && !!(so.kch || so.kcm || so.weekday || so.section || so.grade || so.rxklxm || so.kctsm || so.onlyAvailable || so.gradAvail);
}

export function isLocalFiltersActive(): boolean {
  return (
    search.chip === 'available' ||
    search.local.conflict !== '' ||
    search.local.credits !== '' ||
    search.local.xknote.trim() !== '' ||
    search.local.reviews !== ''
  );
}

/** 服务端模式：当前页切片；浏览模式：无切片 */
export function getVisibleRows(): Course[] {
  if (!isSearchMode()) return computeDisplayed();
  const totalPages = totalPagesNow();
  const page = Math.min(Math.max(1, search.uiPage), Math.max(1, totalPages));
  return computeDisplayed().slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
}

export function totalPagesNow(): number {
  return isSearchMode()
    ? isLocalFiltersActive()
      ? Math.max(1, Math.ceil(computeDisplayed().length / PAGE_SIZE))
      : search.totalPages || Math.max(1, Math.ceil(computeDisplayed().length / PAGE_SIZE))
    : 0;
}

export function getPager(): { curPage: number; totalPages: number; totalRows: number; count: number; incomplete: boolean } {
  const totalPages = totalPagesNow();
  const curPage = isSearchMode() ? Math.min(Math.max(1, search.uiPage), Math.max(1, totalPages)) : search.browsePage;
  return { curPage, totalPages, totalRows: search.totalRows, count: computeDisplayed().length, incomplete: search.incomplete };
}

export function getDisplayed(): Course[] {
  return computeDisplayed();
}

// ─── 动作 ─────────────────────────────────────────────────────

const isLocalChipNow = () => localChip(search.chip);

export function onInput(v: string): void {
  search.q = v;
  if (isLocalChipNow()) {
    // 本地筛选（已选/候补/必修…）不查服务端：熄灭仍在飞的服务端查询指示，
    // 否则「上一个服务端查询在飞 → 切到本地筛选」会一直显示搜索中
    search.searching = false;
    return;
  }
  scheduleServerQuery(false);
}

export function onEnter(): void {
  if (isLocalChipNow()) return;
  scheduleServerQuery(true);
}

export function clearQuery(): void {
  search.q = '';
  if (isLocalChipNow()) return;
  scheduleServerQuery(true);
}

export function setChip(c: string): void {
  search.chip = c;
  search.uiPage = 1;
  if (localChip(c)) {
    // 同 onInput：切到本地筛选立即熄灭服务端查询指示；并撤掉仍在 500ms 防抖队列里
    // 的那一发（本地筛选不需要它，否则定时器一到又把指示点亮 → 本地页显示搜索中）
    clearTimeout(ssTimer);
    ssTimer = undefined;
    search.searching = false;
    return;
  }
  if (c === 'all' && !search.rows && search.serverSig !== serverSig()) {
    scheduleServerQuery(true);
  } else if (search.serverSig !== serverSig()) {
    scheduleServerQuery(false);
  }
}

export function setServerField(k: 'day' | 'period' | 'grade' | 'tongshi' | 'feature' | 'bksrem' | 'yjsrem', v: string): void {
  search.server[k] = v;
  search.uiPage = 1;
  if (isLocalChipNow()) return;
  scheduleServerQuery(false);
}

export function setLocalField(k: 'conflict' | 'credits' | 'reviews' | 'sort' | 'xknote', v: string): void {
  search.local[k] = v;
  search.uiPage = 1;
}

/** 浏览跳页前快照当前页（分页错配时回滚，上游 PR #46 同款）；仅首次进入浏览跳页时快照 */
function beginBrowseNavigate(page: number): void {
  if (!search.browseRestore) {
    search.browseRestore = {
      page: search.browsePage || 1,
      rows: search.rows,
      totalPages: search.totalPages,
      totalRows: search.totalRows,
      browseHasMore: search.browseHasMore,
    };
  }
  search.browsePage = Math.max(1, page);
  search.serverSig = '';
  scheduleServerQuery(true);
}

export function gotoPage(n: number): void {
  if (!isSearchMode()) {
    beginBrowseNavigate(n);
    return;
  }
  search.uiPage = Math.min(Math.max(1, n), Math.max(1, totalPagesNow()));
}

// ─── 在途查询取消（新查询一发起就 abort 旧请求）───────────────────
// 旧版只靠 serverSig 后验丢弃结果：旧请求仍会跑到 15s 超时，风暴护栏还会继续
// 翻页/补抓/重试，白白打满代理 token。现在「新查询/新 loadAll 发起」时 abort
// 上一枚控制器，取消沿 fetch → paged/runPool → serverSearch* 逐层原样上抛，
// 上层凭 isAbortError 静默。只此一处触发取消：普通渲染与同一查询的重跑不误杀。
let ssCtl: AbortController | null = null;

export function loadAll(): void {
  if (search.loadingAll) return;
  search.loadingAll = true;
  search.loadAllNonce++;
  const sigAtStart = serverSig();
  // 与当前查询共用同一控制器：新查询一发起即取消本次全量（旧版只能等请求自己跑完）
  const signal = ssCtl?.signal;
  void (async () => {
    try {
      const opts = Object.assign({}, search.optsSnapshot || buildSearchOpts(), { forceAll: true, signal });
      const res = await withForeground(() => serverSearchStorm(toCtx(), opts));
      if (serverSig() !== sigAtStart) {
        console.warn(TAG, 'load all 过期丢弃（查询已变化）');
      } else {
        const rows = applyServerRows(res);
        search.incomplete = !!(res.totalRows && rows.length < res.totalRows);
        if (res.totalPages) search.totalPages = res.totalPages;
        if (res.totalRows) search.totalRows = res.totalRows;
        search.error = pageError(res);
      }
    } catch (e) {
      // 被新查询取消：静默（不写 rows/error/loadingAll 之外的任何状态）
      if (isAbortError(e)) return;
      console.warn(TAG, 'load all:', e);
    } finally {
      search.loadingAll = false;
    }
  })();
}

/** 落定服务端结果（三处调用点共用的三连）：标记行内状态 → 替换展示行 → 并池 */
function applyServerRows(res: ServerSearchResult): Course[] {
  const rows = res.rows || [];
  applyMarks(rows);
  search.rows = rows;
  if (rows.length) mergeRows(rows);
  return rows;
}

function applyMarks(rows: Course[]): void {
  const selKeys = new Set(session.allCourses.filter(c => c.selected).map(c => keyOf(c.code, c.seq)));
  const candKeys = new Set(session.candidateCourses.map(c => keyOf(c.code, c.seq)));
  markRows(rows, selKeys, candKeys);
}

function toCtx() {
  return { SEM: session.SEM, BASE: session.BASE, isZhjwxk: session.isZhjwxk, isZhjw: session.isZhjw, isWebvpn: session.isWebvpn };
}

let ssTimer: ReturnType<typeof setTimeout> | undefined;
export function scheduleServerQuery(immediate: boolean): void {
  clearTimeout(ssTimer);
  // 取消时序：scheduleServerQuery（防抖/立即两支都走）→ abort 上一枚 → 新建控制器
  // → 由本轮 runServerQuery 携带新 signal。旧查询的请求就此中断（DevTools 里 canceled），
  // 不再空跑到 15s；旧轮的结果由 serverSig 后验与 AbortError 双保险丢弃。
  ssCtl?.abort();
  ssCtl = new AbortController();
  // 置真收口：每一次排定的服务端查询（防抖与立即）都在这里点亮「正在搜索」。
  // 旧版这行只写在 onInput 里、且排在 scheduleServerQuery 之后——onEnter/clearQuery/
  // setChip/setServerField/gotoPage(浏览跳页)/启动首查统统不置真，查询期间左上角
  // 毫无反应，用户误以为系统查不到（假死）。
  search.searching = true;
  if (immediate) {
    ssTimer = undefined;
    void runServerQuery();
    return;
  }
  ssTimer = setTimeout(() => {
    ssTimer = undefined;
    void runServerQuery();
  }, 500);
}

let ssBusy = false;
let ssPending = false;

export async function runServerQuery(): Promise<void> {
  // 不经 scheduleServerQuery 的直接调用（错误态「重试」按钮）没有控制器：补建一枚，
  // 让这一发同样可被下一次新查询取消
  if (!ssCtl) ssCtl = new AbortController();
  // 本轮沿用进入时的控制器：guard 循环的「同一查询重跑」不得借用新查询的 signal
  // （新查询已 abort 旧控制器 → 本轮下一轮请求会立刻抛 AbortError 而不是双跑）
  const sig = ssCtl.signal;
  if (ssBusy) {
    ssPending = true;
    return;
  }
  ssBusy = true;
  // 不经 scheduleServerQuery 的直接调用（错误态「重试」按钮）同样亮指示
  search.searching = true;
  let aborted = false;
  try {
    for (let guard = 0; guard < 4; guard++) {
      // 每轮开始判废：被取消就静默收口（不写 rows/error，也不消耗跳转意图）
      if (sig.aborted) {
        aborted = true;
        break;
      }
      const wantSig = serverSig();
      const opts = buildSearchOpts();
      opts.signal = sig;
      const queryMode = !!(opts.kch || opts.kcm || opts.weekday || opts.section || opts.grade || opts.rxklxm || opts.kctsm || opts.onlyAvailable || opts.gradAvail);
      if (!queryMode) opts.page = search.browsePage || 1;
      let res;
      try {
        res = queryMode
          ? await withForeground(() => serverSearchStorm(toCtx(), opts))
          : await withForeground(() => serverSearch(toCtx(), opts));
        // 请求落地时已被取消：这批结果作废，静默退出（新查询的结果在路上）
        if (sig.aborted) {
          aborted = true;
          break;
        }
        if (queryMode && opts.kch && !(res.rows || []).length) {
          const poolHit = session.allCourses.find(c => c.name && (c.code === opts.kch || c.code.startsWith(opts.kch!)));
          if (poolHit) {
            console.log(TAG, '课号 0 行 → 课名重搜:', opts.kch, '→', poolHit.name);
            const res2 = await withForeground(() => serverSearchStorm(toCtx(), Object.assign({}, opts, { kch: '', kcm: poolHit.name })));
            if ((res2.rows || []).length) {
              res = res2;
              opts.kcm = poolHit.name;
            }
          }
        }
        // 浏览模式分页错配检测/回滚（上游 PR #46 同款）：请求页 > 服务端 totalPages
        // = 会话游标被扰动 → 重试一次，仍错则恢复原页并报错
        let browseBroken = false;
        if (!queryMode) {
          const requestedPage = opts.page || 1;
          const mismatch = (r: ServerSearchResult): boolean => {
            const rtp = r.totalPages || 0;
            return requestedPage > 1 && rtp > 0 && requestedPage > rtp;
          };
          if (mismatch(res)) {
            console.warn(TAG, '浏览分页错配:', requestedPage, '/', res.totalPages, '重试一次');
            res = await withForeground(() => serverSearch(toCtx(), Object.assign({}, opts, { page: requestedPage })));
            browseBroken = mismatch(res);
          }
        }
        if (browseBroken) {
          const rb = search.browseRestore;
          if (rb) {
            search.browsePage = rb.page;
            search.rows = rb.rows;
            search.totalPages = rb.totalPages;
            search.totalRows = rb.totalRows;
            search.browseHasMore = rb.browseHasMore;
          }
          search.browseRestore = null;
          search.error = '教务返回分页异常，已保留原页码';
          // 恢复原页后指纹已变：主动落定并停止重迭代，否则循环会重拉成功页把提示清掉
          search.serverSig = serverSig();
          break;
        } else {
          if (!queryMode) search.browseRestore = null;
          const rows = applyServerRows(res);
          search.browseHasMore = res.pageKind === 'ok' && rows.length > 0;
          search.totalPages = res.totalPages || 0;
          search.totalRows = res.totalRows || 0;
          search.incomplete = queryMode && !!(res.totalRows && rows.length < res.totalRows);
          search.error = pageError(res);
        }
      } catch (e) {
        // 取消不是查询失败：静默退出，不写 rows/error/browseHasMore，也不落 warn
        if (isAbortError(e)) {
          aborted = true;
          break;
        }
        console.warn(TAG, 'server search scheduled:', e);
        search.rows = search.rows || [];
        search.browseHasMore = false;
        search.error = '查询失败：' + (e instanceof Error ? e.message : String(e));
      }
      if (serverSig() === wantSig) {
        // 落定：记下已应用的指纹（setChip/loadAll/跳转补爬的过期守卫据此生效）
        search.serverSig = wantSig;
        const snap: SearchOpts = { ...opts };
        delete snap['page'];
        delete snap['forceAll'];
        // signal 属于当次请求：不进快照，否则 loadAll/补爬会捡到一枚（可能已 abort 的）旧信号
        delete snap['signal'];
        search.optsSnapshot = snap;
        break;
      }
    }
  } finally {
    ssBusy = false;
    // 收尾（含异常路径）：只有确实没有后续查询在排队时才熄灭「正在搜索」——
    // 防抖定时器与 ssPending 续跑都算在途，否则上一轮刚结束的收尾会把
    // scheduleServerQuery 刚置真的指示覆盖成 false（假死根因之二）。
    // 被取消的旧轮同样走此守卫：新查询的 ssTimer/ssPending 在途 → 指示不闪断。
    if (!ssPending && !ssTimer) search.searching = false;
  }
  if (ssPending) {
    ssPending = false;
    void runServerQuery();
    return;
  }
  // 防抖仍有后续查询：与 ssPending 同口径，指示与定位都留给下一轮收尾
  if (ssTimer) return;
  // 被取消的旧轮不得消费跳转意图：定位交给新查询收尾时做（否则旧行/空 rows 会白清意图）
  if (aborted) return;
  highlightJumpTarget();
}

/** 浏览模式跳页 */
export function browseGoto(page: number): void {
  beginBrowseNavigate(page);
}

// ─── 跳转定位（课表/草稿 → 左侧搜索定位高亮） ─────────────────
// 身份仲裁（上游 #33「课序会骗人」同款分层）：课序会陈旧/缺位，教师才是最高身份。
// 匹配序：课号+课序+教师 → 课号+教师（唯一直认）→ 课号+课序（旧行为）→ 放弃高亮不冒认。
// 课号粒度（seq='0'，如培养方案条目）：该课任一课序即达，不再白爬全量（上游 67053db）。

export function jumpTo(code: string, seq: string, teacher?: string): void {
  search.chip = 'all';
  for (const k of Object.keys(search.server)) search.server[k as keyof typeof search.server] = '';
  for (const k of Object.keys(search.local)) search.local[k as keyof typeof search.local] = '';
  search.uiPage = 1;
  search.q = code;
  // 新跳转作废在途定位调用，且不继承旧高亮（旧版全局可变意图 + 无条件清码，
  // 两次连点会互清 intent：新查询回来 jumpCode 已空 → 永不定位、停在上一次课班）
  search.jumpNonce++;
  search.lastHit = { code: '', seq: '' };
  search.jumpCode = code;
  search.jumpSeq = seq || '0';
  search.jumpTeacher = teacher || '';
  search.serverSig = '';
  search.rows = null;
  scheduleServerQuery(true);
}

export async function highlightJumpTarget(): Promise<void> {
  const nonce = search.jumpNonce; // 本次意图代数：每个 await 后据此判废
  const code = search.jumpCode;
  if (!code) return;
  const seq = search.jumpSeq;
  const teacher = search.jumpTeacher;
  let rows = search.rows || [];
  // 分层匹配在 domain/jump.findJumpTarget（纯函数、可测）：rows 须先按 q 过滤
  const targeted = () => {
    const q = search.q.toLowerCase();
    const src = q ? rows.filter(c => entryMatchesQ(c, q)) : rows;
    return findJumpTarget(src, { code, seq, teacher });
  };
  let hit = targeted();
  if (!hit && search.incomplete && search.totalPages >= 2 && search.totalPages <= 25 && !search.loadingAll) {
    console.log(TAG, '跳转目标未落在已探测页，自动补齐全量（共', search.totalRows, '行 /', search.totalPages, '页）:', code + '_' + normSeq(seq || '0'));
    const sigAt = serverSig();
    try {
      // 补爬同样属于读链路：带当前 signal，新查询/新全量发起时一起取消
      const opts = Object.assign({}, search.optsSnapshot || buildSearchOpts(), { forceAll: true, signal: ssCtl?.signal });
      const res = await withForeground(() => serverSearchStorm(toCtx(), opts));
      // 补爬期间又发生跳转：旧意图作废，不动 rows / lastHit / 新意图
      if (search.jumpNonce !== nonce) return;
      // 查询条件变了：旧结果不可认，意图保留给下一次查询的定位
      if (serverSig() !== sigAt) return;
      applyServerRows(res);
      search.incomplete = false;
      rows = search.rows || [];
      hit = targeted();
    } catch (e) {
      // 补爬被取消：按旧 rows 判「未命中」再清码回顶会吃掉新查询的意图——留给新查询收尾
      if (isAbortError(e)) return;
      /* fail-soft */
    }
  }
  if (search.jumpNonce !== nonce) return;
  // 本次跳转落定：清意图（含 jumpSeq——旧版从不复位，留下陈旧课序）
  search.jumpCode = '';
  search.jumpSeq = '';
  search.jumpTeacher = '';
  if (!hit) {
    // 诚实缺省：判不出不高亮，并清 lastHit 让列表回顶（否则停在上一次的课班）
    search.lastHit = { code: '', seq: '' };
    search.scrollSeq++;
    return;
  }
  search.uiPage = Math.floor(hit.idx / PAGE_SIZE) + 1;
  // lastHit 存行原始 seq：高亮选择器按 data-seq={c.seq} 原样匹配（归一化 '1' 会失配 '01'）
  search.lastHit = { code, seq: hit.row.seq || '0' };
  search.scrollSeq++;
}
