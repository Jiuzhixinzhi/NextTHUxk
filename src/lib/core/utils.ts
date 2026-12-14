// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 通用工具
// ═══════════════════════════════════════════════════════════════

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** 课序号归一：教务各页前导零不一致（志愿统计 "1" vs 选课页 "01"） */
export const normSeq = (s: string | number | undefined | null) => String(parseInt(String(s ?? ''), 10) || 0);

/** 复合键：code + 归一课序 */
export const keyOf = (code: string | number, seq: string | number | undefined | null) =>
  String(code) + '_' + normSeq(seq);

/** 中止构造器（DOMException 缺失的环境退回同名 Error，判定口径一致） */
export function abortError(msg = 'Aborted'): Error {
  return typeof DOMException === 'function' ? new DOMException(msg, 'AbortError') : Object.assign(new Error(msg), { name: 'AbortError' });
}

/** 取消判定：上层据此静默（取消不是失败，不得写 rows/error、不得记 warn） */
export function isAbortError(e: unknown): boolean {
  if (!e || (typeof e !== 'object' && typeof e !== 'function')) return false;
  return (e as { name?: unknown }).name === 'AbortError';
}

/** 固定并发度跑完一批异步任务。
 *  第 4 参 signal：同一批任务内出队前判废——已取消则抛 AbortError 且不再启动新任务；
 *  在途任务的取消由任务自身的请求 signal 负责（其 reject 会原样穿过 Promise.all）。 */
export async function runPool<T>(items: T[], concurrency: number, fn: (item: T, idx: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortError();
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      // 出队前判废：任一 worker 观察到取消即抛，Promise.all 立刻落定，其余 worker 不再取新任务
      if (signal?.aborted) throw abortError();
      const idx = i++;
      await fn(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
}

/** trailing debounce */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  return function (this: unknown, ...args: A) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), ms);
  };
}

// 小写化缓存（校名/课名种类有限，无泄漏风险）
const _lowerCache = new Map<string, string>();
export const lc = (s: string | undefined | null): string => {
  if (!s) return '';
  let v = _lowerCache.get(s);
  if (v === undefined) {
    v = s.toLowerCase();
    _lowerCache.set(s, v);
  }
  return v;
};

/** 预览/控制台时间格式：M/D HH:MM */
export const fmtTime = (ts?: number) => {
  if (!ts) return '无';
  const d = new Date(ts);
  return d.getMonth() + 1 + '/' + d.getDate() + ' ' + d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
};
