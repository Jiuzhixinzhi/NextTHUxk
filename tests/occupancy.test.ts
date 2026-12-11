// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 草稿占用域测试：课程占用段生成 / 占用身份 / 同源影子不互判冲突
// 纯域，不依赖 svelte（occupancy / conflict 均为纯函数）
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import { occupancyKey, occupancyOf, isOccupiedBy } from '../src/lib/domain/occupancy';
import { buildPreviewSpans, conflictsWithPreview, detectConflicts, rowKeyOf } from '../src/lib/domain/conflict';

const course = (v: Record<string, unknown> = {}) => ({ code: '1', seq: '01', name: '甲', ...v }) as never;

/** 课 A 的影子占用（由草稿行派生：sourceKey = keyOf('1','01') = '1_1'） */
const shadow = (v: Record<string, unknown> = {}) =>
  ({ code: 'manual-1', seq: '0', name: '甲', day: 1, begin: '09:50', end: '11:25', week: '1-16周', time: '', manual: true, credits: 0, sourceKey: '1_1', ...v }) as never;

describe('occupancyOf（课程时间 → 占用段）', () => {
  const seg = (v: Record<string, unknown>) => occupancyOf({ code: '1', seq: '01', name: '课', ...v } as never)[0]!;

  it('第二大节：2/4 学分 09:50–11:25；3/5 学分 12:15', () => {
    for (const credits of [2, 4]) {
      expect(seg({ time: '1-2(1-16周)', credits })).toEqual({ day: 1, begin: '09:50', end: '11:25', week: '1-16周', when: '3-4节' });
    }
    for (const credits of [3, 5]) {
      expect(seg({ time: '1-2(1-16周)', credits })).toMatchObject({ day: 1, begin: '09:50', end: '12:15', when: '3-4节' });
    }
  });

  it('第六大节：2cr 19:20–20:55；3cr 19:20–21:45', () => {
    expect(seg({ time: '1-6(1-16周)', credits: 2 })).toMatchObject({ day: 1, begin: '19:20', end: '20:55', when: '11-12节' });
    expect(seg({ time: '1-6(1-16周)', credits: 3 })).toMatchObject({ day: 1, begin: '19:20', end: '21:45', when: '11-12节' });
  });

  it('1cr 体育（baseFlag:ty）视作 2cr 收短，对齐课块；1cr 必修仍长区间（对照）', () => {
    // DraftCourse 没有 attr/typeLabel：baseFlag 是唯一的体育线索
    expect(seg({ time: '1-2(1-16周)', credits: 1, baseFlag: 'ty' })).toMatchObject({ day: 1, begin: '09:50', end: '11:25' });
    expect(seg({ time: '1-6(1-16周)', credits: 1, baseFlag: 'ty' })).toMatchObject({ begin: '19:20', end: '20:55' });
    // 对照组：非体育 1cr 学分不足以判定只排 2 小节，保持长区间
    expect(seg({ time: '1-2(1-16周)', credits: 1, baseFlag: 'bx' })).toMatchObject({ day: 1, begin: '09:50', end: '12:15' });
  });

  it('多时段拆多段（周次各带各的）', () => {
    const rows = occupancyOf({ code: '1', seq: '01', name: '课', time: '1-2(1-16周),2-2(9-16周)', credits: 2 } as never);
    expect(rows).toHaveLength(2);
    expect(rows.map(r => [r.day, r.begin, r.end, r.week])).toEqual([
      [1, '09:50', '11:25', '1-16周'],
      [2, '09:50', '11:25', '9-16周'],
    ]);
  });

  it('周次随课程时间串（1-8 周不占 9-16 周、单周保留）', () => {
    expect(seg({ time: '1-2(1-8周)', credits: 2 })).toMatchObject({ week: '1-8周' });
    expect(seg({ time: '2-6(单周)', credits: 3 })).toMatchObject({ day: 2, week: '单周' });
  });

  it('time 不可解析 → []', () => {
    expect(occupancyOf({ code: '1', seq: '01', name: '课', time: '时间待定', credits: 2 } as never)).toEqual([]);
    expect(occupancyOf({ code: '1', seq: '01', name: '课', time: '', credits: 3 } as never)).toEqual([]);
  });
});

describe('occupancyKey（占用段身份）', () => {
  const base = { sourceKey: '1_1', day: 1, begin: '09:50', end: '11:25', week: '1-16周' };

  it('同源同段同周相等', () => {
    expect(occupancyKey({ ...base })).toBe(occupancyKey({ ...base }));
  });

  it('不同周 / 不同源不相等', () => {
    expect(occupancyKey({ ...base, week: '1-8周' })).not.toBe(occupancyKey(base));
    expect(occupancyKey({ ...base, week: undefined })).not.toBe(occupancyKey(base));
    expect(occupancyKey({ ...base, sourceKey: '2_1' })).not.toBe(occupancyKey(base));
    expect(occupancyKey({ ...base, sourceKey: undefined, code: 'manual-9' })).not.toBe(occupancyKey(base));
  });

  it('无来源时退化为手工 code（周次缺省为空段）', () => {
    const manual = { code: 'manual-9', day: 1, begin: '09:50', end: '11:25' };
    expect(occupancyKey(manual)).toBe('manual-9|1|09:50|11:25|');
    expect(occupancyKey({ ...manual, week: '全周' })).toBe('manual-9|1|09:50|11:25|全周');
  });
});

describe('isOccupiedBy（课班是否已有派生占用）', () => {
  it('按来源课班键命中；手工占用（无 sourceKey）不计', () => {
    const list = [{ sourceKey: '1_1' }, { sourceKey: undefined }, { code: 'manual-3' }];
    expect(isOccupiedBy(list, '1_1')).toBe(true);
    expect(isOccupiedBy(list, '2_1')).toBe(false);
    expect(isOccupiedBy([], '1_1')).toBe(false);
  });
});

describe('冲突检测：同源影子不和自己冲突', () => {
  const A = course({ name: 'A', time: '1-2(1-16周)', credits: 2 });

  it('课程与其影子占用 → 0 条（rowKeyOf 归并到来源课班键）', () => {
    expect(rowKeyOf(shadow({ name: 'A' }))).toBe(rowKeyOf(A));
    expect(detectConflicts([A], [shadow({ name: 'A' })])).toHaveLength(0);
  });

  it('A/B 本来冲突时加 A 的影子仍只报 1 条（配对去重）', () => {
    const B = course({ code: '2', seq: '01', name: 'B', time: '1-2(1-16周)', credits: 2 });
    const cs = detectConflicts([A, B], [shadow({ name: 'A' })]);
    expect(cs).toHaveLength(1);
    expect([cs[0]!.a, cs[0]!.b].sort()).toEqual(['A', 'B']);
  });

  it('影子按自身周次判定：1-8 周影子不撞 9-16 周课，撞 1-16 周课', () => {
    const early = shadow({ week: '1-8周' });
    const late = course({ code: '3', seq: '01', name: '后期', time: '1-2(9-16周)', credits: 2 });
    const full = course({ code: '4', seq: '01', name: '全周', time: '1-2(1-16周)', credits: 2 });
    expect(detectConflicts([late], [early])).toHaveLength(0);
    expect(detectConflicts([full], [early])).toHaveLength(1);
  });
});

describe('预览冲突：影子 key 归并到来源课（自排除）', () => {
  it('buildPreviewSpans 的影子 key === 来源课 key', () => {
    const A = course({ name: 'A', time: '1-2(1-16周)', credits: 2 });
    const spans = buildPreviewSpans([A], [shadow({ name: 'A' })]);
    expect(spans).toHaveLength(2);
    expect(new Set(spans.map(s => s.key))).toEqual(new Set(['1_1']));
  });

  it('conflictsWithPreview 不把自己的影子算进去', () => {
    const A = course({ name: 'A', time: '1-2(1-16周)', credits: 2 });
    const spans = buildPreviewSpans([A], [shadow({ name: 'A' })]);
    expect(conflictsWithPreview(A as never, spans)).toHaveLength(0);
  });

  it('他课仍能命中影子占用的时段（周次相交）', () => {
    const B = course({ code: '2', seq: '01', name: 'B', time: '1-2(1-16周)', credits: 2 });
    expect(conflictsWithPreview(B as never, buildPreviewSpans([], [shadow({ name: 'A' })]))).toHaveLength(1);
  });

  it('同一冲突同时来自课行与其影子 → 只报 1 条', () => {
    // 场景：先登记占用（影子），后该课变已选（课行）——预览里同源两段同处一格。
    // 课行的 when 是「3-4节」、影子是「09:50-11:25」：去重键必须用区间身份，否则报两条。
    const A = course({ name: 'A', time: '1-2(1-16周)', credits: 2 });
    const B = course({ code: '2', seq: '01', name: 'B', time: '1-2(1-16周)', credits: 2 });
    const spans = buildPreviewSpans([A], [shadow({ name: 'A' })]);
    expect(spans).toHaveLength(2); // 课行 + 影子，同源两段
    const cs = conflictsWithPreview(B as never, spans);
    expect(cs).toHaveLength(1);
    expect(cs[0]!.name).toBe('A');
  });
});
