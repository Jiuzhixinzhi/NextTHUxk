// ═══════════════════════════════════════════════════════════════
// NextTHUxk — net 层测试：WebVPN 壳页判定 / 重进冷却状态机 / HTTP 错误原因 /
// fetch 取消合并（调用方 abort 与 15s 超时都必须能中止在途请求）
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it, vi } from 'vitest';
import { extractHttpReason, fetchPage, isWebvpnShell, shouldReenter } from '../src/lib/net/http';
import { isSsoLoginHtml, isXkDeadHtml } from '../src/lib/api/search';
import { isAbortError } from '../src/lib/core/utils';

describe('死页细分（SSO 登录页 vs 会话死页）', () => {
  it('SSO 特征命中（换票救不了）', () => {
    expect(isSsoLoginHtml('<a href="do/off/ui/auth/login">登录</a>')).toBe(true);
    expect(isSsoLoginHtml('passLogin()')).toBe(true);
    expect(isSsoLoginHtml('电子身份服务系统')).toBe(true);
    expect(isSsoLoginHtml('<html>选课系统 trr2</html>')).toBe(false);
  });

  it('会话死页不再吞并 SSO 特征', () => {
    expect(isXkDeadHtml('<html>accessDenied</html>')).toBe(true);
    expect(isXkDeadHtml('用户登陆超时或访问内容不存在。请重试')).toBe(true);
    expect(isXkDeadHtml('do/off/ui/auth/login')).toBe(false);
    expect(isXkDeadHtml('电子身份服务系统')).toBe(false);
  });
});

describe('isWebvpnShell', () => {
  it('主壳页标记命中', () => {
    expect(isWebvpnShell('<html><script>__vpn_hostname_data</script></html>')).toBe(true);
  });

  it('应用壳页标记命中', () => {
    expect(isWebvpnShell('var __vpn_app_hostname_data = "x";')).toBe(true);
  });

  it('正常教务页/死页不误判', () => {
    expect(isWebvpnShell('<html>选课系统 trr2 accessDenied</html>')).toBe(false);
    expect(isWebvpnShell('')).toBe(false);
  });
});

describe('shouldReenter（60s 冷却状态机）', () => {
  it('首次（无记录）放行', () => {
    expect(shouldReenter(1000, 0)).toBe(true);
    expect(shouldReenter(1000, -1)).toBe(true);
  });

  it('冷却窗口内拒绝', () => {
    expect(shouldReenter(60_000, 60_000)).toBe(false);
    expect(shouldReenter(60_000 + 59_999, 60_000)).toBe(false);
  });

  it('冷却期满放行（含边界）', () => {
    expect(shouldReenter(60_000 + 60_000, 60_000)).toBe(true);
    expect(shouldReenter(0, -60_000)).toBe(true);
  });

  it('自定义冷却窗', () => {
    expect(shouldReenter(10_000, 5_000, 5_000)).toBe(true);
    expect(shouldReenter(9_999, 5_000, 5_000)).toBe(false);
  });
});

describe('extractHttpReason（HTTP 错误原因）', () => {
  it('「最新数据…未发布」归一为固定文案', () => {
    expect(extractHttpReason('<html><body><p>最新数据（2026-2027-1）尚未发布</p></body></html>')).toBe('最新数据尚未发布');
    expect(extractHttpReason('<p>最新数据还未发布，请稍后再来</p>')).toBe('最新数据尚未发布');
    // 标签把两半隔开也要能命中（先落文本，再匹配）
    expect(extractHttpReason('<div>最新数据</div><div>尚未发布</div>')).toBe('最新数据尚未发布');
  });

  it('普通 HTML：去标签、压空白，取可见文本', () => {
    expect(extractHttpReason('<html><head><title>选课系统</title></head><body><p>服务器  繁忙</p></body></html>')).toBe('选课系统 服务器 繁忙');
  });

  it('空串 / 纯标签 → 空', () => {
    expect(extractHttpReason('')).toBe('');
    expect(extractHttpReason('<html>  <body> \n </body></html>')).toBe('');
  });

  it('超长可见文本截断到 80 字', () => {
    const reason = extractHttpReason('<p>' + '甲'.repeat(200) + '</p>');
    expect(reason).toHaveLength(80);
    expect(reason).toBe('甲'.repeat(80));
  });

  it('script / style / 注释不计入可见文本', () => {
    const html = '<script>var x = "最新数据未发布";</script><style>.a{}</style><!-- 最新数据未发布 --><p>出错了</p>';
    expect(extractHttpReason(html)).toBe('出错了');
  });
});

// ─── fetch 取消（fetchWithTimeout 内部，经 fetchPage 观测） ─────
// mock 全局 fetch：记录它收到的 signal，永不自行返回；signal abort → 以 AbortError 拒绝。
// 断言「调用方 abort」与「15s 超时」两条取消路径都作用在同一枚合并 signal 上。
function mockPendingFetch() {
  const orig = globalThis.fetch;
  const seen: AbortSignal[] = [];
  globalThis.fetch = ((_url: string, opts: RequestInit) => {
    const sig = opts.signal as AbortSignal;
    seen.push(sig);
    return new Promise<Response>((_resolve, reject) => {
      sig.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  }) as typeof fetch;
  return {
    seen,
    restore: () => {
      globalThis.fetch = orig;
    },
  };
}

const rejectOf = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

describe('fetch 取消合并（调用方 abort / 15s 超时）', () => {
  it('调用方 abort 立即中断在途请求（signal 被合并，不是被覆盖）', async () => {
    const mock = mockPendingFetch();
    const ctl = new AbortController();
    try {
      const p = fetchPage('https://jw.example.test/x', { signal: ctl.signal });
      expect(mock.seen).toHaveLength(1);
      expect(mock.seen[0]).not.toBe(ctl.signal); // 合并（超时 + 调用方）而非直传
      expect(mock.seen[0]!.aborted).toBe(false);
      ctl.abort();
      expect(mock.seen[0]!.aborted).toBe(true);
      expect(isAbortError(await rejectOf(p))).toBe(true);
    } finally {
      mock.restore();
    }
  });

  it('15s 超时仍生效：请求被中止，但按「失败」而非「取消」上抛', async () => {
    vi.useFakeTimers();
    const mock = mockPendingFetch();
    try {
      const p = fetchPage('https://jw.example.test/x');
      expect(mock.seen[0]?.aborted).toBe(false);
      vi.advanceTimersByTime(15000);
      expect(mock.seen[0]?.aborted).toBe(true); // 超时定时器真的把请求掐了
      const err = await rejectOf(p);
      // 关键：不能是 AbortError——否则上层会把一次慢页超时当成「新查询取消」静默吞掉
      expect(isAbortError(err)).toBe(false);
      expect((err as Error).message).toContain('超时');
    } finally {
      mock.restore();
      vi.useRealTimers();
    }
  });
});
