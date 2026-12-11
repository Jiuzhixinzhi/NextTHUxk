// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 展示行已选/候补标记测试（退课后卡片仍显示「已选」的回归锁）
// 列表渲染的是 search.rows 副本；池已清 → 展示行必须同步清，不得读过期副本。
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import { markRows } from '../src/lib/domain/marks';

interface MarkRow {
  code: string;
  seq: string;
  selected?: boolean;
  isCandidate?: boolean;
}

const row = (v: Partial<MarkRow> = {}): MarkRow => ({ code: 'A', seq: '1', ...v });

describe('markRows · 池口径标记展示行', () => {
  it('池已清 → 展示行清除已选（退课后卡片不再显示「已选」）', () => {
    const r = row({ selected: true });
    markRows([r], new Set(), new Set());
    expect(r.selected).toBe(false);
  });

  it('候选池已清 → 展示行清除候补标记', () => {
    const r = row({ isCandidate: true });
    markRows([r], new Set(), new Set());
    expect(r.isCandidate).toBe(false);
  });

  it('selKeys / candKeys 命中 → 置 true（重新选上可恢复）', () => {
    const r = row();
    markRows([r], new Set(['A_1']), new Set());
    expect(r.selected).toBe(true);
    expect(r.isCandidate).toBe(false);
    markRows([r], new Set(), new Set(['A_1']));
    expect(r.selected).toBe(false);
    expect(r.isCandidate).toBe(true);
  });

  it('无关行不被误标（集合外的行一律 false，行内容原样）', () => {
    const hit = row({ code: 'B', seq: '2', selected: true });
    const other = row({ code: 'C', seq: '3' });
    markRows([hit, other], new Set(['B_2']), new Set());
    expect(hit.selected).toBe(true);
    expect(other.selected).toBe(false);
    expect(other.isCandidate).toBe(false);
    expect(other).toMatchObject({ code: 'C', seq: '3' });
  });

  it('同键两行（课序前导零不同）→ 一并标记/清除（keyOf 归一）', () => {
    const a = row({ seq: '01', selected: true });
    const b = row({ seq: '1', selected: true });
    markRows([a, b], new Set(['A_1']), new Set());
    expect(a.selected).toBe(true);
    expect(b.selected).toBe(true);
    markRows([a, b], new Set(), new Set());
    expect(a.selected).toBe(false);
    expect(b.selected).toBe(false);
  });
});
