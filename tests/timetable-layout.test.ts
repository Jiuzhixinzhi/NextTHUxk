// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 课表预览布局测试：占用覆盖层（不挤占课程分道）+ overlap 标记
// + 整点轴刻度 + 块 title（hover 看钟点）+ 隐藏周末（visibleDays 轴重算 / 提示行）
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import {
  axisHours,
  hiddenDayBadge,
  hiddenDayContent,
  layoutPreview,
  visibleDaysOf,
  weekendHiddenSummary,
} from '../src/lib/domain/timetable-layout';
import { PV_AXIS_BEGIN, PV_AXIS_END } from '../src/lib/domain/time';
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

describe('layoutPreview visibleDays（隐藏周末列：轴按可见天重算）', () => {
  const rows = (): (Course | ManualEvent)[] => [
    course('A', '1-2(全周)'), // 周一 09:50–12:15
    me(1, 6, '07:00', '08:00'), // 周六早于默认轴的块
    me(2, 7, '22:00', '22:30'), // 周日晚于默认轴的块
  ];

  it('隐藏周六：周六 07:00 的块不把 A0 拉到 07:00（仍 480），露出周六则 A0=420', () => {
    const hidden = layoutPreview(rows(), metaOf, { visibleDays: [1, 2, 3, 4, 5, 7] });
    expect(hidden.A0).toBe(PV_AXIS_BEGIN); // 480
    const shown = layoutPreview(rows(), metaOf, { visibleDays: [1, 2, 3, 4, 5, 6, 7] });
    expect(shown.A0).toBe(420);
  });

  it('隐藏周日：周日 22:00–22:30 的块不把 A1 撑到 22:30（仍默认 22:00），露出周日则 A1=1350', () => {
    const hidden = layoutPreview(rows(), metaOf, { visibleDays: [1, 2, 3, 4, 5, 6] });
    // 默认轴 A1 = PV_AXIS_END(21:45) 再按 30 分对齐向上 → 22:00（1320）
    expect(hidden.A1).toBe(1320);
    const shown = layoutPreview(rows(), metaOf, { visibleDays: [1, 2, 3, 4, 5, 6, 7] });
    expect(shown.A1).toBe(1350);
  });

  it('blocks 仍返回全部块（组件按天过滤画列），被隐藏天的块不丢', () => {
    const layout = layoutPreview(rows(), metaOf, { visibleDays: [1, 2, 3, 4, 5] });
    expect(layout.blocks).toHaveLength(3);
    expect(layout.blocks.filter((b) => b.day === 6)).toHaveLength(1);
    expect(layout.blocks.filter((b) => b.day === 7)).toHaveLength(1);
  });

  it('分道/overlap 仍按全部块计算：被隐藏天的重叠课照常 2 道', () => {
    const sat = [
      { code: 'S1', seq: '0', name: '周六甲', time: '6-2(全周)' } as Course,
      { code: 'S2', seq: '0', name: '周六乙', time: '6-2(全周)' } as Course,
      me(9, 6, '10:00', '11:00'),
    ];
    const layout = layoutPreview(sat, metaOf, { visibleDays: [1, 2, 3, 4, 5] });
    expect(layout.blocks.filter((b) => !b.manual).map((b) => b.lanes)).toEqual([2, 2]);
    expect(layout.blocks.find((b) => b.manual)!.overlap).toBe(true);
  });

  it('undet 不受可见天影响：无固定时段的课仍在列表里', () => {
    const rows2: Course[] = [course('U', '')];
    expect(layoutPreview(rows2, metaOf, { visibleDays: [1, 2, 3, 4, 5] }).undet).toHaveLength(1);
  });

  it('空 visibleDays（全部隐藏）回落默认轴 PV_AXIS_BEGIN / PV_AXIS_END', () => {
    const layout = layoutPreview(rows(), metaOf, { visibleDays: [] });
    expect(layout.A0).toBe(PV_AXIS_BEGIN);
    // A1 仍走「30 分对齐向上」：ceil(PV_AXIS_END/30)×30 = 22:00（1320），与无块空表完全一致
    expect(layout.A1).toBe(Math.ceil(PV_AXIS_END / 30) * 30);
    expect(layout.H).toBe(Math.round((layout.A1 - layout.A0) * 0.72));
  });

  it('visibleDaysOf：默认全 7 天；藏六→1..5,7；藏日→1..6；两天都藏→1..5', () => {
    expect(visibleDaysOf(false, false)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(visibleDaysOf(true, false)).toEqual([1, 2, 3, 4, 5, 7]);
    expect(visibleDaysOf(false, true)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(visibleDaysOf(true, true)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('weekendHiddenSummary（控件计数 + 「已隐藏」提示行）', () => {
  // 周六第 2 大节 2 学分 → 09:50–11:25（与决策稿 B2 的示例同形）
  const satCourse = (): Course => ({ code: 'X1', seq: '1', name: '实验课', credits: 2, time: '6-2(全周)' });
  const sunManual = (): ManualEvent => me(1, 7, '14:00', '15:00');

  it('只藏周六且有 1 门课：`周六 1 门已隐藏：实验课 09:50–11:25`', () => {
    const layout = layoutPreview([satCourse()], metaOf);
    const s = weekendHiddenSummary(layout.blocks, true, false);
    expect(s.sat.courses).toBe(1);
    expect(s.sun.courses).toBe(0);
    expect(s.hint).toBe('周六 1 门已隐藏：实验课 09:50–11:25');
  });

  it('自定义占用不称「门」：`周日 1 项已隐藏：例会1 14:00–15:00`', () => {
    const layout = layoutPreview([sunManual()], metaOf);
    const s = weekendHiddenSummary(layout.blocks, false, true);
    expect(s.sun.manual).toBe(1);
    expect(s.sun.courses).toBe(0);
    expect(s.hint).toBe('周日 1 项已隐藏：例会1 14:00–15:00');
  });

  it('两天都藏且有内容：用 ` · ` 连接', () => {
    const layout = layoutPreview([satCourse(), sunManual()], metaOf);
    const s = weekendHiddenSummary(layout.blocks, true, true);
    expect(s.hint).toBe('周六 1 门已隐藏：实验课 09:50–11:25 · 周日 1 项已隐藏：例会1 14:00–15:00');
  });

  it('同日课程 + 占用：`1 门 + 1 项已隐藏`（占用仍不叫「门」）', () => {
    const layout = layoutPreview([satCourse(), me(2, 6, '14:00', '15:00')], metaOf);
    const s = weekendHiddenSummary(layout.blocks, true, false);
    expect(s.sat.courses).toBe(1);
    expect(s.sat.manual).toBe(1);
    expect(s.hint).toBe('周六 1 门 + 1 项已隐藏：实验课 09:50–11:25、例会2 14:00–15:00');
  });

  it('超过 3 项只列前 3 项，末尾补「等 N 项」（N = 该天条目总数）', () => {
    const rows: Course[] = ['6-1', '6-2', '6-3', '6-4'].map(
      (t, i) => ({ code: 'C' + i, seq: '0', name: '课' + i, time: t + '(全周)' }) as Course,
    );
    const layout = layoutPreview(rows, metaOf);
    const s = weekendHiddenSummary(layout.blocks, true, false);
    expect(s.hint.endsWith(' 等 4 项')).toBe(true);
    expect(s.hint.startsWith('周六 4 门已隐藏：')).toBe(true);
    expect(s.hint.split('、')).toHaveLength(3);
  });

  it('同一门课当天两段：算 1 门，但提示里两条时段都列', () => {
    const layout = layoutPreview([course('D', '6-1(全周),6-2(全周)')], metaOf);
    const s = weekendHiddenSummary(layout.blocks, true, false);
    expect(s.sat.courses).toBe(1);
    expect(s.sat.items).toHaveLength(2);
    expect(s.hint.startsWith('周六 1 门已隐藏：')).toBe(true);
  });

  it('没藏 / 藏了但那天没内容 → 不出提示行（空串）', () => {
    const layout = layoutPreview([satCourse(), sunManual()], metaOf);
    expect(weekendHiddenSummary(layout.blocks, false, false).hint).toBe('');
    // 只藏周日，而周日的占用被移除后为空
    const onlySat = layoutPreview([satCourse()], metaOf);
    expect(weekendHiddenSummary(onlySat.blocks, false, true).hint).toBe('');
    // 两天都藏但周末无内容
    const weekdayOnly = layoutPreview([course('W', '1-2(全周)')], metaOf);
    const s = weekendHiddenSummary(weekdayOnly.blocks, true, true);
    expect(s.hint).toBe('');
    expect(s.sat.courses + s.sat.manual + s.sun.courses + s.sun.manual).toBe(0);
  });

  it('提示行按开始时间排序；条目文本带课名与钟点区间', () => {
    const layout = layoutPreview([me(1, 6, '15:00', '16:00'), me(2, 6, '09:00', '10:00')], metaOf);
    expect(hiddenDayContent(layout.blocks, 6).items).toEqual(['例会2 09:00–10:00', '例会1 15:00–16:00']);
  });

  it('控件计数（hiddenDayBadge）：有课=门数；只有占用=项数；两者皆无=0', () => {
    const courseOnly = layoutPreview([satCourse()], metaOf);
    expect(hiddenDayBadge(hiddenDayContent(courseOnly.blocks, 6))).toBe(1);
    const manualOnly = layoutPreview([sunManual()], metaOf);
    expect(hiddenDayBadge(hiddenDayContent(manualOnly.blocks, 7))).toBe(1);
    // 课程 + 占用同日：占用不并入「门」→ 仍按 1 门
    const mixed = layoutPreview([satCourse(), me(2, 6, '14:00', '15:00')], metaOf);
    expect(hiddenDayBadge(hiddenDayContent(mixed.blocks, 6))).toBe(1);
    // 同门课两段仍算 1 门；两天都空 → 0（控件上不显示数字）
    const twoSeg = layoutPreview([course('D', '6-1(全周),6-2(全周)')], metaOf);
    expect(hiddenDayBadge(hiddenDayContent(twoSeg.blocks, 6))).toBe(1);
    const weekdayOnly = layoutPreview([course('W', '1-2(全周)')], metaOf);
    expect(hiddenDayBadge(hiddenDayContent(weekdayOnly.blocks, 6))).toBe(0);
    expect(hiddenDayBadge(hiddenDayContent(weekdayOnly.blocks, 7))).toBe(0);
  });
});
