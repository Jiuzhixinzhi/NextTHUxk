// ═══════════════════════════════════════════════════════════════
// NextTHUxk — core/utils 测试：runPool 取消语义 / isAbortError 判定
// runPool 的取消契约：已取消 → 零任务；中途取消 → 不再出队新任务并抛 AbortError。
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import { abortError, isAbortError, runPool } from '../src/lib/core/utils';

/** 拿到 reject 的原因（断言 AbortError 用） */
const rejectOf = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

describe('isAbortError（取消判定）', () => {
  it('DOMException AbortError → true', () => {
    expect(isAbortError(new DOMException('Aborted', 'AbortError'))).toBe(true);
    expect(isAbortError(abortError())).toBe(true);
  });

  it('普通 Error / DOMException 其他名 → false', () => {
    expect(isAbortError(new Error('boom'))).toBe(false);
    expect(isAbortError(new DOMException('nope', 'TimeoutError'))).toBe(false);
    expect(isAbortError(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(true); // 跨 realm/自定义同名
  });

  it('字符串 / 空值 / 非对象 → false', () => {
    expect(isAbortError('AbortError')).toBe(false);
    expect(isAbortError('')).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError(0)).toBe(false);
    expect(isAbortError({ name: 'AbortError' })).toBe(true);
  });
});

describe('runPool · 取消', () => {
  it('已 aborted → 零任务直接抛 AbortError', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const started: number[] = [];
    const err = await rejectOf(
      runPool([0, 1, 2], 2, async (i) => {
        started.push(i);
      }, ctl.signal),
    );
    expect(started).toEqual([]);
    expect(isAbortError(err)).toBe(true);
  });

  it('中途 abort → 不再启动新任务（在途任务自然结束）', async () => {
    const ctl = new AbortController();
    const started: number[] = [];
    const err = await rejectOf(
      runPool(
        [0, 1, 2, 3, 4, 5],
        2,
        async (i) => {
          started.push(i);
          if (i === 0) ctl.abort();
        },
        ctl.signal,
      ),
    );
    expect(isAbortError(err)).toBe(true);
    // 并发 2：0 号任务起手即取消，1~5 号再没被取出
    expect(started).toEqual([0]);
  });

  it('无 signal 行为不变：全部执行且并发度受限', async () => {
    const started: number[] = [];
    let running = 0;
    let peak = 0;
    await runPool([0, 1, 2, 3, 4], 2, async (i) => {
      started.push(i);
      running++;
      peak = Math.max(peak, running);
      await Promise.resolve();
      running--;
    });
    expect(started.slice().sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('任务自身抛 AbortError → 原样穿过 Promise.all（不折成普通失败）', async () => {
    const err = await rejectOf(
      runPool([0, 1, 2], 1, async (i) => {
        if (i === 1) throw new DOMException('Aborted', 'AbortError');
      }),
    );
    expect(isAbortError(err)).toBe(true);
  });

  it('普通异常照旧上抛', async () => {
    const err = await rejectOf(
      runPool([0], 1, async () => {
        throw new Error('boom');
      }),
    );
    expect((err as Error).message).toBe('boom');
  });
});
