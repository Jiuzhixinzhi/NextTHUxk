// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 课表预览布局测试：占用覆盖层（不挤占课程分道）+ overlap 标记
// + 整点轴刻度 + 块 title（hover 看钟点）
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import { axisHours, layoutPreview } from '../src/lib/domain/timetable-layout';
import type { Course, ManualEvent } from '../src/lib/domain/types';

const metaOf = () => ({ color: '', probLabel: '', bg: '' });

const course = (code: string, time: string): Course => ({
  code,
  seq: '0',
  name: '课' + code,
  time,
});

const me = (id: number, day: number, begin: string, end: string): ManualEvent => ({
  id,
  name: '例会' + id,
  code: 'manual-' + id,
  seq: '0',
  day,
  begin,
  end,
  time: '',
  manual: true,
  credits: 0,
});

describe('layoutPreview 占用覆盖层', () => {
  it('占用与课程重叠：课程保持全宽（lanes=1），占用不分道且 overlap=true', () => {
    // 周一 3-4节（09:50-12:15）+ 周一 10:00-11:00 占用
    const layout = layoutPreview([course('A', '1-2(全周)'), me(1, 1, '10:00', '11:00')], metaOf);
    const cb = layout.blocks.find((b) => b.code === 'A')!;
    const mb = layout.blocks.find((b) => b.manual)!;
    expect(cb.lanes).toBe(1);
    expect(mb.lanes).toBe(1);
    expect(mb.lane).toBe(0);
    expect(mb.overlap).toBe(true);
  });

  it('占用无重叠（同日不相交 / 异日同时段）：overlap=false', () => {
    const layout = layoutPreview(
      [course('A', '1-2(全周)'), me(1, 1, '13:00', '14:00'), me(2, 2, '10:00', '11:00')],
      metaOf,
    );
    const m1 = layout.blocks.find((b) => b.id === 1)!;
    const m2 = layout.blocks.find((b) => b.id === 2)!;
    expect(m1.overlap).toBe(false);
    expect(m2.overlap).toBe(false);
  });

  it('占用彼此重叠仍互相分道，且不影响课程分道', () => {
    const layout = layoutPreview(
      [course('A', '1-2(全周)'), me(1, 1, '10:00', '11:30'), me(2, 1, '10:30', '12:00')],
      metaOf,
    );
    const cb = layout.blocks.find((b) => b.code === 'A')!;
    expect(cb.lanes).toBe(1);
    const m1 = layout.blocks.find((b) => b.id === 1)!;
    const m2 = layout.blocks.find((b) => b.id === 2)!;
    expect(m1.lanes).toBe(2);
    expect(m2.lanes).toBe(2);
    expect(m1.lane).not.toBe(m2.lane);
    expect(m1.overlap).toBe(true);
    expect(m2.overlap).toBe(true);
  });

  it('两门重叠课程照常分道（lanes=2），占用仅作覆盖层', () => {
    const layout = layoutPreview(
      [course('A', '1-2(全周)'), course('B', '1-2(全周)'), me(1, 1, '10:00', '11:00')],
      metaOf,
    );
    const lanes = layout.blocks.filter((b) => !b.manual).map((b) => b.lanes);
    expect(lanes).toEqual([2, 2]);
    const mb = layout.blocks.find((b) => b.manual)!;
    expect(mb.lanes).toBe(1);
    expect(mb.overlap).toBe(true);
  });

  it('边界相接不算重叠（开区间判定）', () => {
    // 课程 09:50-12:15，占用 12:15-13:00 恰好衔接
    const layout = layoutPreview([course('A', '1-2(全周)'), me(1, 1, '12:15', '13:00')], metaOf);
    const mb = layout.blocks.find((b) => b.manual)!;
    expect(mb.overlap).toBe(false);
  });
});

describe('layoutPreview 块键（day/tag 维度）', () => {
  it('同一大节跨两日 → 两块，且各自的 when 只含自己那天', () => {
    // 周一第2大节 + 周三第2大节（time 串 day-大节：1-2=周一第2大节，slot 名 '3-4节'）
    // slot 同名，旧键（无 day）会被 merged 并成一块、丢掉周三
    const layout = layoutPreview([course('A', '1-2(全周),3-2(全周)')], metaOf);
    const blocks = layout.blocks.filter((b) => !b.manual);
    expect(blocks).toHaveLength(2);
    expect(blocks.map((b) => b.day).sort()).toEqual([1, 3]);
    expect(blocks.find((b) => b.day === 1)!.when).toBe('1-3-4节(全周)');
    expect(blocks.find((b) => b.day === 3)!.when).toBe('3-3-4节(全周)');
  });

  it('拆周段仍是同一块（when 文本并集，回归保护）', () => {
    const layout = layoutPreview([course('A', '1-2(1-8周),1-2(10-16周)')], metaOf);
    const blocks = layout.blocks.filter((b) => !b.manual);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.when).toContain('1-8周');
    expect(blocks[0]!.when).toContain('10-16周');
  });

  it('外校课复合日钟点（周二、周四同钟点）→ 两块，day 2 与 day 4', () => {
    const ext: Course = { code: 'PK10001', seq: '1', name: '外校课', time: '', note: '周二、周四 15:00-16:30' };
    const layout = layoutPreview([ext], metaOf);
    const blocks = layout.blocks.filter((b) => !b.manual);
    expect(blocks).toHaveLength(2);
    expect(blocks.map((b) => b.day).sort()).toEqual([2, 4]);
    expect(layout.undet).toHaveLength(0);
  });

  it('同日两段钟点 → 两块且分道不互相覆盖', () => {
    const ext: Course = { code: 'PK10002', seq: '1', name: '外校课', time: '', note: '周二 08:00-09:35;周二 15:00-16:30' };
    const layout = layoutPreview([ext], metaOf);
    const blocks = layout.blocks.filter((b) => !b.manual);
    expect(blocks).toHaveLength(2);
    expect(new Set(blocks.map((b) => b.when)).size).toBe(2);
  });
});

describe('axisHours 整点刻度（轴标签与网格线同源）', () => {
  it('A0 已是整点：首刻度 top=0、labelTop 钳到 2（08:00 不被切一半）', () => {
    const t = axisHours(480, 1305);
    expect(t[0]).toEqual({ top: 0, labelTop: 2, label: '08:00', at: 480 });
  });

  it('A0 是半整点（07:30）：首刻度落在 08:00，标签贴线不压线', () => {
    const t = axisHours(450, 1305);
    // (480-450)×0.72 = 21.6 → 22；labelTop = 22-6 = 16
    expect(t[0]).toEqual({ top: 22, labelTop: 16, label: '08:00', at: 480 });
  });

  it('每 60 分钟一条，末项不超过 A1（A1 非整点时末刻不越过它）', () => {
    const ticks = axisHours(480, 1305);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i]!.at - ticks[i - 1]!.at).toBe(60);
    expect(ticks[ticks.length - 1]!.at).toBeLessThanOrEqual(1305);
    // 08:00–21:00 共 14 条：A1=21:45 非整点，22:00 不画（真实容器里末刻超出即被裁掉）
    expect(ticks).toHaveLength(14);
    expect(ticks[ticks.length - 1]!.label).toBe('21:00');
  });

  it('labelTop 恒 ≥2（任何 A0 都不出现负值/半字）', () => {
    for (const A0 of [450, 480, 495, 510, 0]) {
      for (const t of axisHours(A0, A0 + 600)) expect(t.labelTop).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('layoutPreview 块 title（块内不画时间行，hover 看完整钟点）', () => {
  it('title 含课名/教师/课序/钟点区间/大节文本', () => {
    const rows: Course[] = [{ code: 'A', seq: '1', name: '甲', credits: 4, teacher: '张三', time: '1-2(1-8周)' }];
    const b = layoutPreview(rows, metaOf).blocks[0]!;
    // 1-2 = 周一第2大节；4cr 按 2 小节收短 → 09:50–11:25；大节文本沿用 displayTimeText
    expect(b.title).toBe('甲 · 张三 · 课序1 · 09:50-11:25 · 1-2大节(1-8周)');
  });
});

describe('layoutPreview 块元数据（学分 / 周次原文）', () => {
  it('学分进块；周次原样保留（全周 / 1-16周 不再归一为空串）', () => {
    const rows: Course[] = [
      { code: 'A', seq: '1', name: '甲', credits: 4, teacher: '张三', time: '1-2(1-8周)' },
      { code: 'B', seq: '1', name: '乙', credits: 3, time: '1-2(全周)' },
      { code: 'C', seq: '1', name: '丙', credits: 2, time: '3-2(1-16周)' },
      { code: 'D', seq: '1', name: '丁', credits: 2, time: '5-2(单周)' },
    ];
    const layout = layoutPreview(rows, metaOf);
    const byCode = (c: string) => layout.blocks.find((b) => b.code === c)!;
    expect(byCode('A').credits).toBe(4);
    expect(byCode('A').teacher).toBe('张三');
    expect(byCode('A').week).toBe('1-8周');
    // 用户实测缺陷：全周/1-16周 被 needsWeekLabel 吞成 ''，块内只剩概率
    expect(byCode('B').week).toBe('全周');
    expect(byCode('C').week).toBe('1-16周');
    expect(byCode('D').week).toBe('单周');
  });

  it('同一大节拆周段（1-2(1-9周),1-2(10-16周)）：合并成一段，周次不重复', () => {
    // parseTimeSlots 已按 day+slot 取并集（mergeWeek），布局层再按 key 兜一层：
    // 两处都不得产出「1-16周,1-16周」式的重复文本
    const layout = layoutPreview([course('A', '1-2(1-9周),1-2(10-16周)')], metaOf);
    const blocks = layout.blocks.filter((b) => !b.manual);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.week).toBe('1-16周');
  });

  it('钟点课两段周次：布局层合并得 1-9周,10-16周', () => {
    // 钟点 span 的 tag 即钟点串 → 同起止生成同 key，走 layoutPreview 的 when/week 并集分支
    const ext: Course = {
      code: 'PK10003',
      seq: '1',
      name: '外校课',
      credits: 2,
      time: '',
      note: '周一 08:00-09:40(1-9周);周一 08:00-09:40(10-16周)',
    };
    const layout = layoutPreview([ext], metaOf);
    const blocks = layout.blocks.filter((b) => !b.manual);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.week).toBe('1-9周,10-16周');
  });

  it('week 缺失（占用无周次）→ 空串，块内只留概率', () => {
    const layout = layoutPreview([me(1, 1, '10:00', '11:00')], metaOf);
    expect(layout.blocks.find((b) => b.manual)!.week).toBe('');
  });
});
