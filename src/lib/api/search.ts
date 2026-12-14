// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 服务端课程搜索（kkxxSearch / 页签兜底）
// 中文筛选参数（课名/教师）必须 gbkPercentEncode——GBK 页面 UTF-8 直发解出乱码
// LIKE 匹配不到 → 0 行。风暴护栏：精确课号 1 页；≤25 全量；>25 探 5；页间 30ms 错峰。
// 取消契约：SearchOpts.signal 一路下发到 fetchPage/runPool；AbortError 原样上抛，
// 不得折成 pageKind:'unknown'（那是「异常页」，取消不是失败）。
// ═══════════════════════════════════════════════════════════════
import type { Course, Ctx, ServerSearchResult } from '../domain/types';
import { TAG } from '../core/constants';
import { abortError, isAbortError, keyOf, runPool, sleep } from '../core/utils';
import { fetchPage, fetchPost } from '../net/http';
import { gbkPercentEncode } from '../net/gbk';
import { creditsOf } from '../domain/credits';

/** SSO 统一认证登录页（上游 #38 死页细分之一）：主会话真没了，换票/重进救不了，
 *  只会再次 302。与会话超时壳页是两种病——后者可自愈，前者须重新登录。 */
export function isSsoLoginHtml(html: string): boolean {
  return !!html && (html.includes('do/off/ui/auth/login') || html.includes('passLogin') || html.includes('电子身份服务系统'));
}

export function isXkDeadHtml(html: string): boolean {
  return (
    html.includes('accessDenied') ||
    html.includes('用户登陆超时或访问内容不存在。请重试') ||
    html.includes('__vpn_app_hostname_data') ||
    html.includes('__vpn_hostname_data')
  );
}

export function parseCatalog(doc: Document): Course[] {
  const out: Course[] = [];
  doc.querySelectorAll('tr.trr2').forEach(row => {
    const tds = row.querySelectorAll('td');
    if (tds.length < 11) return;
    const cell = (i: number) => (tds[i]?.textContent || '').trim().replace(/\s+/g, ' ');
    const code = cell(1);
    const name = cell(3);
    // 外校课课号带前缀：PK/GPK/BW——纯字母数字且至少含一个数字
    if (!code || !name || !/^[A-Za-z0-9]+$/.test(code) || !/\d/.test(code)) return;
    const bksCap = parseInt(cell(6)) || 0;
    const bksRem = parseInt(cell(7)) || 0;
    const teacherLink = tds[5]?.querySelector('a[href*="showJsDetail"]');
    const teacherId = teacherLink?.getAttribute('href')?.match(/p_jsh=([^&]+)/)?.[1] || '';
    const detailHref = tds[3]?.querySelector('a[href*="showToXs"]')?.getAttribute('href') || '';
    const attrCell = [...tds].map(td => (td.textContent || '').trim()).find(c => c === '必修' || c === '限选' || c === '任选');
    out.push({
      code,
      seq: cell(2),
      name,
      credits: creditsOf(code, parseFloat(cell(4)) || 0),
      teacher: cell(5),
      teacherId,
      department: cell(0),
      time: cell(10),
      capacity: bksCap,
      remaining: bksRem,
      available: bksRem > 0,
      selected: false,
      queue: '',
      group: cell(0),
      attr: attrCell || '',
      detailUrl: detailHref,
      note: cell(11),
      xkTextNote: cell(11),
      courseFeature: cell(12),
      grade: cell(13),
      tongshiGroup: cell(18),
      gradCapacity: parseInt(cell(8)) || 0,
      gradRemaining: parseInt(cell(9)) || 0,
      volRequired: '',
      volElective: '',
      volOptional: '',
      volSports: '',
    });
  });
  return out;
}

export interface SearchOpts {
  page?: number;
  kch?: string;
  kcm?: string;
  teacher?: string;
  department?: string;
  weekday?: string;
  section?: string;
  grade?: string;
  rxklxm?: string;
  kctsm?: string;
  onlyAvailable?: boolean;
  gradAvail?: boolean;
  forceAll?: boolean;
  /** 调用方取消信号（新查询/新全量发起时 abort）：只走读链路，写接口不接此信号 */
  signal?: AbortSignal;
}

// ─── 会话游标（上游 PR #46 同款核心：会话键 + 显式 reset）────────
// kkxxSearch 依赖服务端会话记住「当前查询」，浏览翻页（无参 page=N）延续上次结果集。
// 后台补拉并发请求会改写该会话 → 前台翻页拿错页。此处在「查询签名变化」时先裸发一次
// kkxxSearch 重建会话，使每次查询都从确定基线开始（即使被扰动也能自愈）。
let _searchSessionKey = '';

function sessionKeyOf(ctx: Ctx, o: SearchOpts): string {
  return JSON.stringify([
    ctx.SEM,
    ctx.BASE,
    (o.kch || '').trim(),
    (o.kcm || '').trim(),
    (o.teacher || '').trim(),
    o.department || '',
    o.weekday || '',
    o.section || '',
    o.grade || '',
    o.rxklxm || '',
    o.kctsm || '',
    !!o.onlyAvailable,
    !!o.gradAvail,
  ]);
}

/** 裸发一次 kkxxSearch 重置服务端会话（不带筛选参数、不带 page） */
async function resetSearchSession(ctx: Ctx, signal?: AbortSignal): Promise<void> {
  const { SEM, BASE } = ctx;
  await fetchPage(BASE + '/xkBks.vxkBksJxjhBs.do?m=kkxxSearch&p_xnxq=' + encodeURIComponent(SEM) + '&_t=' + Date.now(), {
    signal,
  });
}

/** 单页服务端搜索（pageKind：ok=有行；empty=结果页但 0 行；unknown=异常页） */
export async function serverSearch(ctx: Ctx, o: SearchOpts = {}): Promise<ServerSearchResult> {
  const { SEM, BASE } = ctx;
  if (!ctx.isZhjwxk && !ctx.isWebvpn) return { rows: [], pageKind: 'unknown' };
  // 已取消：零请求直接抛（Storm 的每一页都经过这里，也是补抓轮的中断点）
  if (o.signal?.aborted) throw abortError();
  const page = Math.max(1, o.page || 1);
  const enc = gbkPercentEncode;
  const parts = ['m=kkxxSearch', 'p_xnxq=' + encodeURIComponent(SEM)];
  if (page > 1) parts.push('page=' + page);
  if (o.kch && o.kch.trim()) parts.push('p_kch=' + encodeURIComponent(o.kch.trim()));
  const kw = o.kcm && o.kcm.trim();
  if (kw) parts.push('p_kcm=' + enc(kw));
  const teacher = o.teacher && o.teacher.trim();
  if (teacher) parts.push('p_zjjsxm=' + enc(teacher));
  if (o.department) parts.push('p_kkdwnm=' + encodeURIComponent(o.department));
  if (o.weekday) parts.push('p_skxq=' + encodeURIComponent(o.weekday));
  if (o.section) parts.push('p_skjc=' + encodeURIComponent(o.section));
  if (o.grade) parts.push('p_ssnj=' + encodeURIComponent(o.grade));
  if (o.rxklxm) parts.push('p_rxklxm=' + encodeURIComponent(o.rxklxm));
  if (o.kctsm) parts.push('p_kctsm=' + encodeURIComponent(o.kctsm));
  if (o.onlyAvailable) parts.push('p_bkskyl_ig=0');
  if (o.gradAvail) parts.push('p_yjskyl_ig=0');
  const url = BASE + '/xkBks.vxkBksJxjhBs.do?' + parts.join('&') + '&_t=' + Date.now();
  const key = sessionKeyOf(ctx, o);
  const needReset = key !== _searchSessionKey;
  let html: string;
  try {
    if (needReset) await resetSearchSession(ctx, o.signal);
    html = await fetchPage(url, { signal: o.signal });
    // 落地即已取消：结果作废并按取消上抛（不得判成 ok/empty 写进上层）
    if (o.signal?.aborted) throw abortError();
    if (needReset && !isSsoLoginHtml(html) && !isXkDeadHtml(html)) _searchSessionKey = key;
  } catch (e) {
    if (isAbortError(e)) throw e;
    return { rows: [], pageKind: 'unknown', htmlHead: String(e instanceof Error ? e.message : e) };
  }
  if (isSsoLoginHtml(html)) {
    return { rows: [], pageKind: 'sso', htmlHead: '统一认证登录页（主会话已注销）' };
  }
  if (isXkDeadHtml(html)) {
    return { rows: [], pageKind: 'unknown', htmlHead: '会话死页（' + html.replace(/<[^>]+>/g, ' ').trim().slice(0, 80) + '）' };
  }
  const rows = parseCatalog(new DOMParser().parseFromString(html, 'text/html'));
  const tp = /共\s*(\d+)\s*页/.exec(html);
  const totalPages = tp ? parseInt(tp[1]!, 10) : undefined;
  const tr = /共\s*[\d,]+\s*页（共\s*([\d,]+)\s*条记录/.exec(html);
  const totalRows = tr ? parseInt(tr[1]!.replace(/,/g, ''), 10) : undefined;
  if (rows.length > 0) return { rows, page, hasMore: true, totalPages, totalRows, pageKind: 'ok' };
  const isResultPage = html.includes('选课文字说明') || html.includes('trr2');
  return isResultPage
    ? { rows, page, hasMore: false, totalPages, pageKind: 'empty' }
    : { rows, page, hasMore: false, totalPages, totalRows, pageKind: 'unknown', htmlHead: html.slice(0, 600).replace(/\s+/g, ' ') };
}

// ─── 外校课号页签检索兜底（教务 web UI 同款路径：任选→限选→必修）───
export function parseTabGrid(html: string, attr: string): Course[] {
  const out: Course[] = [];
  for (const seg of html.match(/gridData\w*\s*=\s*\[[\s\S]*?\];/g) || []) {
    const rows = seg.match(/\[\s*"(?:[^"\\]|\\.)*"(?:\s*,\s*"(?:[^"\\]|\\.)*")+\s*\]/g) || [];
    for (const row of rows) {
      const cells: string[] = [];
      const cre = /"((?:[^"\\]|\\.)*)"/g;
      let cm: RegExpExecArray | null;
      while ((cm = cre.exec(row)) !== null) cells.push(cm[1]!);
      if (cells.length < 9) continue;
      const name = (cells[3] || '').replace(/<[^>]+>/g, '').trim();
      const code = (cells[4] || '').trim();
      if (!code || !name || !/\d/.test(code)) continue;
      let seq = (cells[5] || '').trim();
      const rid = (cells[0] || '').match(/value='([^']*);([^']*);([^']*);'/);
      if (rid && rid[2] === code && rid[3]) seq = rid[3];
      out.push({
        code,
        seq: seq || '0',
        name,
        attr: (cells[1] || '').replace(/<[^>]+>/g, '').trim() || attr || '',
        time: cells[6] || '',
        teacher: cells[7] || '',
        credits: creditsOf(code, parseFloat(cells[8] || '') || 0),
        capacity: 0,
        remaining: 0,
        available: true,
        selected: false,
        queue: '',
        group: '',
        note: '',
        xkTextNote: '',
        partial: true,
      });
    }
  }
  return out;
}

export async function tabSearchByKch(ctx: Ctx, kch: string, signal?: AbortSignal): Promise<Course[]> {
  const { SEM, BASE } = ctx;
  if (!ctx.isZhjwxk && !ctx.isWebvpn) return [];
  const tabs = [
    { m: 'rxSearch', flag: 'rx', attr: '任选' },
    { m: 'xxSearch', flag: 'xx', attr: '限选' },
    { m: 'bxSearch', flag: 'bx', attr: '必修' },
  ];
  for (const tab of tabs) {
    if (signal?.aborted) throw abortError();
    try {
      let fh = await fetchPage(BASE + '/xkBks.vxkBksXkbBs.do?m=' + tab.m + '&p_xnxq=' + SEM + '&tokenPriFlag=' + tab.flag + '&p_kch=' + encodeURIComponent(kch) + '&_t=' + Date.now(), { signal });
      if (isXkDeadHtml(fh) || isSsoLoginHtml(fh)) continue;
      if (!/gridData\w*\s*=/.test(fh)) {
        const token = (fh.match(/name="token"\s+value="([^"]+)"/) || [])[1] || '';
        if (!token) continue;
        try {
          fh = await fetchPost(
            BASE + '/xkBks.vxkBksXkbBs.do',
            new URLSearchParams({ m: tab.m, page: '', token, p_xnxq: SEM, tokenPriFlag: tab.flag, p_kch: kch, p_kcm: '', p_rxklxm: '' }),
          );
        } catch (e) {
          if (isAbortError(e)) throw e;
          continue;
        }
      }
      const rows = parseTabGrid(fh, tab.attr);
      if (rows.length) {
        console.log(TAG, '外校课号页签检索命中:', kch, tab.attr, rows.length + ' 行');
        return rows;
      }
    } catch (e) {
      // 取消不是「该页签失败」：原样上抛，别让护栏继续试下一个页签
      if (isAbortError(e)) throw e;
      console.warn(TAG, 'tabSearch ' + tab.m + ':', e);
    }
  }
  return [];
}

/** 风暴护栏版服务端搜索：精确课号 1 页；≤25 全量；>25 或未知探 5；forceAll 显式全量。 */
export async function serverSearchStorm(ctx: Ctx, o: SearchOpts = {}): Promise<ServerSearchResult> {
  // 循环（含下面的递归兜底）开始处判废：已取消则零请求抛出
  if (o.signal?.aborted) throw abortError();
  const exactCode = !o.kcm && !!(o.kch || '').trim();
  const first = await serverSearch(ctx, { ...o, page: 1 });
  let rows = first.rows || [];
  if (!rows.length && exactCode && !/^\d+$/.test((o.kch || '').trim())) {
    const tabRows = await tabSearchByKch(ctx, (o.kch || '').trim(), o.signal);
    if (tabRows.length) return { rows: tabRows, page: 1, hasMore: false, totalPages: 1, totalRows: tabRows.length, pageKind: 'ok', viaTab: true };
  }
  const tp = first.totalPages || 0;
  const probeTo = exactCode && !o.forceAll ? 1 : o.forceAll ? (tp > 0 ? tp : 25) : tp > 0 ? (tp <= 25 ? tp : 5) : 25;
  if (probeTo > 1) {
    const merged = new Map<string, Course>();
    rows.forEach(r => merged.set(keyOf(r.code, r.seq), r));
    const pages: number[] = [];
    for (let p = 2; p <= probeTo; p++) pages.push(p);
    // 页抓取：0 行（serverSearch 内部吞网络/死页错误返回 0 行，不抛）或 0 新键
    // （服务端忽略 page 回吐首页内容）都算失败，进重试队列（上游 ad46dd3 同款）
    const runPages = async (ps: number[], concurrency: number, staggerMs: number): Promise<number[]> => {
      const fails: number[] = [];
      await runPool(
        ps,
        concurrency,
        async (p, idx) => {
          await sleep(staggerMs * (idx % concurrency));
          try {
            const r = await serverSearch(ctx, { ...o, page: p });
            let added = 0;
            (r.rows || []).forEach(row => {
              // 精确课号深页护栏：教务忽略筛选回吐未过滤行，只收课号前缀命中（防污染池）
              if (exactCode && !String(row.code || '').startsWith((o.kch || '').trim())) return;
              const k = keyOf(row.code, row.seq);
              if (!merged.has(k)) {
                merged.set(k, row);
                rows.push(row);
                added++;
              }
            });
            if (!(r.rows || []).length || added === 0) fails.push(p);
          } catch (e) {
            // 取消原样上抛：不进「失败页重试队列」（否则取消会被当成限流重试两轮）
            if (isAbortError(e)) throw e;
            fails.push(p);
            console.warn(TAG, 'server search page', p, e);
          }
        },
        o.signal,
      );
      return fails;
    };
    let fails = await runPages(pages, 5, 30);
    // 失败页降并发降速重试两轮（教务/WebVPN 对连发限流：用户实锤「加载全部」47/427 只装下零头）
    for (let round = 0; round < 2 && fails.length; round++) {
      if (o.signal?.aborted) throw abortError();
      console.warn(TAG, '翻页失败重试（第 ' + (round + 1) + ' 轮）:', fails.join(','));
      fails = await runPages(fails, 2, 250);
    }
    if (fails.length) console.warn(TAG, '翻页仍失败:', fails.join(','), '——部分页教务限流，可再点「加载全部」续拉');
  }
  // 教师名兜底：课名 0 行且非纯数字 → 换教师通道重试一次
  if (!rows.length && o.kcm && o.kcm.trim() && !/^\d+$/.test(o.kcm.trim()) && !o.teacher) {
    const retry = await serverSearchStorm(ctx, { ...o, kcm: '', teacher: o.kcm.trim() });
    if (retry.rows && retry.rows.length) return retry;
  }
  return {
    rows,
    totalPages: first.totalPages,
    totalRows: first.totalRows,
    pageKind: rows.length ? 'ok' : (first.pageKind || 'empty'),
    htmlHead: first.htmlHead,
  };
}

export function isCodeLike(kw: string): boolean {
  const k = String(kw || '').trim();
  return k.length >= 5 && !/[\u4e00-\u9fff]/.test(k) && /\d/.test(k) && /^[A-Za-z0-9][-A-Za-z0-9]*$/.test(k);
}

