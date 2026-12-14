// ═══════════════════════════════════════════════════════════════
// NextTHUxk — HTTP 封装（WebVPN 壳页自愈：重进入口根换票）
// ═══════════════════════════════════════════════════════════════
import { decodeBest } from './decode';
import { TAG } from '../core/constants';
import { isAbortError } from '../core/utils';

/** 调用方 signal + 超时 signal 合并（任一 abort 即中止）。
 *  AbortSignal.any（Firefox 128+ / Chrome 116+）可用时直接用，旧引擎逐个转发兜底。 */
function mergeSignals(signals: AbortSignal[]): AbortSignal {
  const any = (AbortSignal as unknown as { any?: (list: AbortSignal[]) => AbortSignal }).any;
  if (typeof any === 'function') return any(signals);
  const ctl = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      ctl.abort(s.reason);
      break;
    }
    s.addEventListener('abort', () => ctl.abort(s.reason), { once: true });
  }
  return ctl.signal;
}

/** 15s 超时（AbortController）：无超时则单请求挂起会卡死一切等待它的链路。
 *  调用方自带 signal 时必须合并——旧版 `...opts` 后直接写 signal 会盖掉调用方
 *  signal，上层「取消在途请求」的意图随之丢失。
 *  超时与取消都会让 fetch 以 AbortError 拒绝，但语义不同：调用方取消要原样上抛
 *  AbortError（新查询发起，上层静默丢弃）；本方超时是「请求失败」，折成普通 Error
 *  交给分页重试梯与错误提示——否则一次慢页超时会被当成取消，静默吞掉整个查询。 */
async function fetchWithTimeout(url: string, opts: RequestInit): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  const caller = opts.signal || null;
  try {
    return await fetch(url, {
      credentials: 'include',
      ...opts,
      signal: caller ? mergeSignals([ctl.signal, caller]) : ctl.signal,
    });
  } catch (e) {
    if (isAbortError(e) && !caller?.aborted) throw new Error('请求超时（15s）');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ─── HTTP 错误原因（纯函数，可单测） ──────────────────────────
/** 从错误响应 HTML 提取可读原因：去脚本/样式/注释/标签、压空白后
 *  ①「最新数据…未发布」→ 归一为「最新数据尚未发布」；
 *  ②否则取可见文本前 80 字；③无可见文本返回 ''。 */
export function extractHttpReason(html: string): string {
  const text = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  if (/最新数据[\s\S]{0,40}?未发布/.test(text)) return '最新数据尚未发布';
  return text.slice(0, 80);
}

/** 错误分支专用：按各抓取函数既有 charset 规则解码响应体（只在 !ok 分支读流）。
 *  'page' = fetchPageRaw（声明优先 / 探测兜底）；'probe' = fetchPageDual（双解码取最优）；
 *  'post' = fetchPost（教务表单响应默认 GBK）。 */
async function decodeErrorBody(resp: Response, url: string, mode: 'page' | 'probe' | 'post'): Promise<string> {
  const buf = await resp.arrayBuffer();
  if (mode === 'probe') return decodeBest(buf, url);
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (mode === 'post') return new TextDecoder(ct.includes('utf-8') ? 'utf-8' : 'gbk').decode(buf);
  if (ct.includes('gb')) return new TextDecoder('gbk').decode(buf);
  if (ct.includes('utf-8')) return new TextDecoder('utf-8').decode(buf);
  return decodeBest(buf, url);
}

/** !ok → 带原因的 Error（原因取错误页可见文本；错误体读不到时只留状态码） */
async function httpFailure(resp: Response, url: string, mode: 'page' | 'probe' | 'post'): Promise<Error> {
  let reason = '';
  try {
    reason = extractHttpReason(await decodeErrorBody(resp, url, mode));
  } catch {
    /* 错误体不可读（流已消费/截断）：仅报状态码 */
  }
  return new Error('HTTP ' + resp.status + (reason ? ' · ' + reason : ''));
}

// ─── WebVPN 壳页自愈（上游 v2.0.1 同款语义） ──────────────────
// 主 WebVPN 会话（SVPNWISSESSION）活着、仅 wengine_vpn_ticket 过期时，
// 请求被 302 到壳页；重进一次教务入口根（BASE）即自动换票，无需退出登录。
// 壳页由 WebVPN 网关产生（动作未达教务、token 未消耗），GET/POST 重试均安全。

/** 壳页标记（ASCII，gbk/utf8 双解码均可见） */
export function isWebvpnShell(html: string): boolean {
  return html.includes('__vpn_hostname_data') || html.includes('__vpn_app_hostname_data');
}

/** 60s 冷却判定（纯函数，供单测）：合流窗口内只重进一次 */
export function shouldReenter(now: number, lastAt: number, cooldownMs = 60000): boolean {
  return lastAt <= 0 || now - lastAt >= cooldownMs;
}

let reenterHook: (() => Promise<boolean>) | null = null;
let lastReenterAt = 0;
let reenterInFlight: Promise<boolean> | null = null;

/** session store 启动时注入换票函数（net 禁止 import stores，反向注入保分层） */
export function setWebvpnReenter(fn: (() => Promise<boolean>) | null): void {
  reenterHook = fn;
}

/** 单飞行重进：进行中的换票全窗共用；冷却内不重进（false=放弃本轮自救） */
function runReenter(): Promise<boolean> {
  if (reenterInFlight) return reenterInFlight;
  if (!reenterHook || !shouldReenter(Date.now(), lastReenterAt)) return Promise.resolve(false);
  lastReenterAt = Date.now();
  reenterInFlight = reenterHook()
    .catch((e: unknown) => {
      console.warn(TAG, 'webvpn 重进入口失败:', e);
      return false;
    })
    .finally(() => {
      setTimeout(() => {
        reenterInFlight = null;
      }, 0);
    });
  return reenterInFlight;
}

/** 自愈壳：壳页命中 → 重进换票 → 重试原请求一次；失败保留首次响应给上层诊断 */
async function withShellHeal<T>(raw: () => Promise<T>, textOf: (t: T) => string): Promise<T> {
  const first = await raw();
  if (!isWebvpnShell(textOf(first))) return first;
  const ok = await runReenter();
  if (!ok) return first;
  try {
    return await raw();
  } catch (e2) {
    console.warn(TAG, 'webvpn 换票后重试仍失败，保留壳页给上层诊断', e2);
    return first;
  }
}

/** 原体抓取（无自愈）：单解码，Content-Type 声明优先，否则编码探测。
 *  换票钩子抓入口根必须用原体——入口根若也是壳页要如实诊断而非再触发重进。 */
export async function fetchPageRaw(url: string, opts: RequestInit = {}): Promise<string> {
  const resp = await fetchWithTimeout(url, opts);
  if (!resp.ok) throw await httpFailure(resp, url, 'page');
  const buf = await resp.arrayBuffer();
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('gb')) return new TextDecoder('gbk').decode(buf);
  if (ct.includes('utf-8')) return new TextDecoder('utf-8').decode(buf);
  return decodeBest(buf, url);
}

/** 单解码抓取（自愈壳） */
export function fetchPage(url: string, opts: RequestInit = {}): Promise<string> {
  return withShellHeal(() => fetchPageRaw(url, opts), t => t);
}

/** 双解码抓取：返回 gbk/utf8 两种解码，由调用方按解析结果挑 */
export async function fetchPageDual(url: string, opts: RequestInit = {}): Promise<{ gbk: string; utf8: string }> {
  return withShellHeal(
    async () => {
      const resp = await fetchWithTimeout(url, opts);
      if (!resp.ok) throw await httpFailure(resp, url, 'probe');
      const buf = await resp.arrayBuffer();
      return {
        gbk: new TextDecoder('gbk').decode(buf),
        utf8: new TextDecoder('utf-8').decode(buf),
      };
    },
    t => t.gbk,
  );
}

/** 教务响应统一 GET+POST 便捷入口（写接口响应 GBK-only 解码的不一致在此统一） */
export async function fetchPost(url: string, body: URLSearchParams | string): Promise<string> {
  return withShellHeal(
    async () => {
      const resp = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      if (!resp.ok) throw await httpFailure(resp, url, 'post');
      const buf = await resp.arrayBuffer();
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('utf-8')) return new TextDecoder('utf-8').decode(buf);
      // 教务表单 POST 响应默认 GBK
      return new TextDecoder('gbk').decode(buf);
    },
    t => t,
  );
}
