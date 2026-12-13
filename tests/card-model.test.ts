// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 课程卡视图模型测试（容量条/开课线/中签链/折叠行/冲突摘要）
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import { courseCardModel, type CardInput } from '../src/lib/domain/card-model';
import { buildPreviewSpans } from '../src/lib/domain/conflict';
import type { Course, Flag } from '../src/lib/domain/types';

const course = (v: Record<string, unknown> = {}): Course =>
  ({ code: 'A', seq: '01', name: '甲课', credits: 3, time: '1-2(1-16周)', typeCode: '1', ...v }) as unknown as Course;

function input(c: Course, extra: Partial<CardInput> = {}): CardInput {
  return {
    course: c,
    isQueuePhase: false,
    selFlag: 'bx' as Flag,
    selZy: 1,
    queueDataMap: {},
    candidateCourses: [],
    allCourses: [c],
    hist: undefined,
    conflictSpans: [],
    ...extra,
  };
}

const qd = (qRemaining: number, qQueue: number, qCapacity = 40) => ({
  A_1: { code: 'A', seq: '01', qRemaining, qQueue, qCapacity },
});

describe('courseCardModel · 课余量容量条', () => {
  it('三数口径 + 配色取自占用比（与 volColor 同源）', () => {
    const m = courseCardModel(input(course({ capacity: 40, remaining: 33 }), { isQueuePhase: true, queueDataMap: qd(7, 5) }));
    expect(m.cs).toMatchObject({ used: 33, rem: 7, queue: 5, cap: 40 });
    expect(m.capText).toMatchObject({ text: '已选33 · 余7 · 排队5', title: '已选33 · 余7 · 排队5 · 容量40' });
    expect(m.capText!.pct).toBeCloseTo(82.5);
  });

  it('候补行加位次前缀（卡片「第」/折叠行无「第」）', () => {
    const cand = course({ code: 'A', seq: '01', myPos: 2, queueTotal: 9 });
    const m = courseCardModel(
      input(course({ capacity: 40, remaining: 33 }), { isQueuePhase: true, queueDataMap: qd(7, 5), candidateCourses: [cand] }),
    );
    expect(m.capText!.text).toBe('候补第2/9 · 已选33 · 余7 · 排队5');
    expect(m.miniNum!.text).toBe('候补2/9 · 余7 · 排队5');
    expect(m.miniNum!.title).toBe('已选33 · 余7 · 排队5 · 容量40');
  });

  it('无容量数据 → 容量条/开课线/折叠行数字一并缺省', () => {
    const m = courseCardModel(input(course({ capacity: 0 }), { isQueuePhase: true }));
    expect(m.cs).toBeNull();
    expect(m.capText).toBeNull();
    expect(m.openRisk).toBeNull();
    expect(m.miniNum).toBeNull();
  });
});

describe('courseCardModel · 预选级联条', () => {
  const volCourse = () => course({ capacity: 35, remaining: 5, volCapacity: 5, volApplied: 30, volRequired: '(1)1,29,0' });

  it('本批志愿齐备：同志愿N争s · 已选(上批+优先)，条宽走需求口径', () => {
    const m = courseCardModel(input(volCourse(), { selFlag: 'bx' as Flag, selZy: 2 }));
    expect(m.cascade).toMatchObject({ pool: 5, prior: 1, peers: 29, seats: 4 });
    expect(m.capText!.text).toBe('29/4 · 已选31');
    expect(m.capText!.title).toBe('已选30(上批)+1(优先) · 同志愿29争4 · 总容量35');
    expect(m.capText!.pct).toBe(100); // 需求 60 / 35 越界 → 收敛 100
  });

  it('本类型志愿串缺 → 灰条回退搜索页裸数据', () => {
    const m = courseCardModel(input(volCourse(), { selFlag: 'xx' as Flag, selZy: 1 }));
    expect(m.cascade!.hasVol).toBe(false);
    expect(m.capText).toMatchObject({ text: '已选30 · 余5', color: '#9aa1ac' });
    expect(m.capText!.title).toContain('本批志愿数据缺');
  });

  it('无容量亦无搜索页锁定 → 无容量条', () => {
    const m = courseCardModel(input(course({ code: 'A', seq: '01' })));
    expect(m.cascade).toBeNull();
    expect(m.capText).toBeNull();
  });
});

describe('courseCardModel · 开课线（少于 5 人）', () => {
  it('课余量按已选数，预选按锁定+报名数', () => {
    const queued = courseCardModel(input(course({ capacity: 10, remaining: 7 }), { isQueuePhase: true }));
    expect(queued.openRisk).toEqual({ used: 3, label: '已选' });
    const preset = courseCardModel(input(course({ capacity: 40, remaining: 37 })));
    expect(preset.openRisk).toEqual({ used: 3, label: '报名' });
  });

  it('达线（=5）与零占用不计风险', () => {
    expect(courseCardModel(input(course({ capacity: 10, remaining: 5 }), { isQueuePhase: true })).openRisk).toBeNull();
    expect(courseCardModel(input(course({ capacity: 40, remaining: 40 }))).openRisk).toBeNull();
  });
});

describe('courseCardModel · 中签链与涨跌', () => {
  it('预选：节点含 active 当前选法；课余量阶段无链', () => {
    const c = course({ capacity: 35, remaining: 5, volCapacity: 5, volApplied: 30, volRequired: '(1)1,29,0' });
    const m = courseCardModel(input(c, { selFlag: 'bx' as Flag, selZy: 2 }));
    expect(m.chain.length).toBeGreaterThan(0);
    expect(m.chain.find((n) => n.active)!.label).toBe('必2');
    expect(m.chain.find((n) => n.active)!.flag).toBe('bx');
    expect(courseCardModel(input(c, { isQueuePhase: true })).chain).toEqual([]);
  });

  it('涨跌：课余量阶段与历史不足 2 点均不显示', () => {
    expect(courseCardModel(input(course(), { isQueuePhase: true })).delta).toBeNull();
    expect(courseCardModel(input(course())).delta).toBeNull();
  });
});

describe('courseCardModel · 同课班池行借数（展示行无志愿数据）', () => {
  // 展示行 = 搜索页行（只有裸容量）；池行 = 按池定向补拉过志愿统计的同课班行
  const searchRow = () => course({ code: 'A', seq: '01' });
  // 单值志愿串由 parseVolArr 右对齐到 3 志愿（'10' → [0,0,10]），故取 3 志愿：报名 10 / 可争位 5 → 50%
  const poolRow = () => course({ code: 'A', seq: '1', volCapacity: 5, volOptional: '10' });

  it('展示行无志愿数据 + 池行有 → 概率字段按池行取数（课表同源）', () => {
    const m = courseCardModel(input(searchRow(), { allCourses: [poolRow()], selFlag: 'rx' as Flag, selZy: 3 }));
    expect(m.cascade).toMatchObject({ pool: 5, peers: 10, seats: 5, hasVol: true });
    expect(m.meta.percentLabel).toBe('50%');
    expect(m.chain.find((n) => n.active)).toMatchObject({ label: '任3', pct: '50%', ratio: '10/5' });
    expect(m.capText!.text).toBe('10/5');
  });

  it('展示行自带志愿数据 → 一律用展示行，不被池行覆盖', () => {
    // 展示行 4/10（可争位 10、报名 4）；池行 8/4（可争位 4、报名 8）——数值刻意不同
    const own = course({ code: 'A', seq: '01', volCapacity: 10, volRequired: '4,0,0' });
    const pool = course({ code: 'A', seq: '1', volCapacity: 4, volRequired: '8,0,0' });
    const m = courseCardModel(input(own, { allCourses: [pool], selFlag: 'bx' as Flag, selZy: 1 }));
    expect(m.cascade).toMatchObject({ pool: 10, peers: 4, seats: 10 });
    expect(m.meta.percentLabel).toBe('100%');
    expect(m.chain.find((n) => n.active)).toMatchObject({ label: '必1', pct: '100%', ratio: '4/10' });
    expect(m.capText!.text).toBe('4/10');
  });

  it('无池行 → 仍为「无数据」，每格 ratio 也填满', () => {
    const m = courseCardModel(input(searchRow(), { allCourses: [], selFlag: 'rx' as Flag, selZy: 1 }));
    expect(m.cascade).toBeNull();
    expect(m.meta.label).toBe('无数据');
    expect(m.chain.length).toBe(9);
    expect(m.chain.every((n) => !!n.ratio)).toBe(true);
    expect(m.chain.find((n) => n.active)).toMatchObject({ pct: '无数据', ratio: '无数据' });
  });
});

describe('courseCardModel · 已选展示行借池行志愿号/类型码（用户实测报：法语（第二外国语））', () => {
  // 展示行 = 搜索行经 applyMarks 打上已选标记：只写 selected，zy/typeCode 仍是空
  const markedRow = (v: Record<string, unknown> = {}) => course({ code: 'A', seq: '01', selected: true, zy: 0, typeCode: '', ...v });
  // 池行 = 权威数据源（assignZy 写入 zy/typeCode）
  const poolRow = (v: Record<string, unknown> = {}) =>
    course({ code: 'A', seq: '1', selected: true, zy: 1, typeCode: '007', typeLabel: '任选', volCapacity: 5, volOptional: '10,5,0', ...v });

  it('展示行 zy=0/typeCode 空 + 池行 zy=1/007 → 志愿号与类型码按池行，1 志愿格高亮', () => {
    const m = courseCardModel(input(markedRow(), { allCourses: [poolRow()], selFlag: 'bx' as Flag, selZy: 2 }));
    expect(m.curZy).toBe(1);
    expect(m.curFlag).toBe('rx');
    expect(m.selZyDisp).toBe(1);
    expect(m.miniNum).toMatchObject({ text: '第1志愿', title: '任选' });
    const active = m.chain.filter((n) => n.active);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ flag: 'rx', zy: 1, label: '任1' });
    expect(m.meta.percentLabel).toBe('50%');
  });

  it('展示行 zy=0 + 池行 zy=2 → 高亮 2 志愿（操作行与链不分裂）', () => {
    const m = courseCardModel(input(markedRow(), { allCourses: [poolRow({ zy: 2 })], selFlag: 'bx' as Flag, selZy: 3 }));
    expect(m.curZy).toBe(2);
    expect(m.curFlag).toBe('rx');
    expect(m.selZyDisp).toBe(2);
    expect(m.miniNum).toMatchObject({ text: '第2志愿', title: '任选' });
    expect(m.chain.find((n) => n.active)).toMatchObject({ flag: 'rx', zy: 2, label: '任2' });
  });

  it('展示行 zy=0 且无池行 → 志愿号未知：不兜底 3 志愿，链无高亮、概率无数据', () => {
    const m = courseCardModel(input(markedRow(), { allCourses: [], selFlag: 'bx' as Flag, selZy: 3 }));
    expect(m.curZy).toBe(0);
    expect(m.selZyDisp).toBe(0);
    expect(m.chain.length).toBe(9);
    expect(m.chain.some((n) => n.active)).toBe(false);
    expect(m.meta.label).toBe('无数据');
    expect(m.cascade).toBeNull();
  });

  it('已选展示行 zy=0 且池行 zy=0 → 仍为未知（不自造 3 志愿）', () => {
    const m = courseCardModel(input(markedRow(), { allCourses: [poolRow({ zy: 0, typeCode: '' })] }));
    expect(m.curZy).toBe(0);
    expect(m.selZyDisp).toBe(0);
    expect(m.chain.some((n) => n.active)).toBe(false);
  });
});

describe('courseCardModel · 任选优先档（我符合优先）', () => {
  // 法语（第二外国语）同款量级：优先 19 人、本批池 28 席 → 优先通道 100%；
  // 普通 1 志愿 31 人争 28-19=9 席 → 29%
  const priCourse = (v: Record<string, unknown> = {}) =>
    course({ code: 'A', seq: '01', volOptional: '(19)31,10,8', volCapacity: 28, ...v });

  it('勾上「我符合优先」→ meta 切优先档、priStat 带人数、链里有优先格', () => {
    const m = courseCardModel(input(priCourse(), { selFlag: 'rx' as Flag, selZy: 1, priorityMine: true }));
    expect(m.priStat).toMatchObject({ count: 19 });
    expect(m.priStat!.prob.percentLabel).toBe('100%');
    expect(m.meta).toMatchObject({ percentLabel: '100%', flagLabel: '任选', zy: 1 });
    const pri = m.chain.find((n) => n.pri);
    expect(pri).toMatchObject({ label: '优先', pct: '100%', zy: 0, flag: 'rx' });
    expect(m.chain).toHaveLength(10); // 9 常规格 + 优先独立格
  });

  it('不勾 → meta 回到普通 1 志愿（优先人数已从席位里扣掉）', () => {
    const m = courseCardModel(input(priCourse(), { selFlag: 'rx' as Flag, selZy: 1, priorityMine: false }));
    expect(m.meta.percentLabel).toBe('29%');
    expect(m.meta.ratioLabel).toBe('31/9');
    expect(m.priStat).not.toBeNull(); // 开关仍在（优先格始终展示系统给的优先人数）
  });

  it('无优先档 → priStat null、链无优先格，勾不勾 meta 都一样', () => {
    const plain = () => course({ code: 'A', seq: '01', volOptional: '31,10,8', volCapacity: 28 });
    const off = courseCardModel(input(plain(), { selFlag: 'rx' as Flag, selZy: 1 }));
    const on = courseCardModel(input(plain(), { selFlag: 'rx' as Flag, selZy: 1, priorityMine: true }));
    expect(on.priStat).toBeNull();
    expect(on.meta.percentLabel).toBe(off.meta.percentLabel);
    expect(on.meta).toEqual(off.meta);
    expect(on.chain.some((n) => n.pri)).toBe(false);
    expect(on.chain).toHaveLength(9);
  });
});

describe('courseCardModel · 优先志愿行（教务已声明我在优先档）', () => {
  // 展示行 = 搜索行经 applyMarks 打上已选标记（zy/typeCode 空）；池行带 zyPri（教务志愿格「优先志愿」）
  const marked = () => course({ code: 'A', seq: '01', selected: true, zy: 0, typeCode: '' });
  const poolPri = (v: Record<string, unknown> = {}) =>
    course({ code: 'A', seq: '1', selected: true, zy: 0, zyPri: true, typeCode: '007', typeLabel: '任选', volOptional: '(19)31,10,8', volCapacity: 28, ...v });

  it('概率走优先档（priProb，与「我符合优先」同源）；zy=0、菜单/折叠行显示「优先志愿」', () => {
    const m = courseCardModel(input(marked(), { allCourses: [poolPri()] }));
    expect(m.zyPri).toBe(true);
    expect(m.curZy).toBe(0);
    expect(m.selZyDisp).toBe(0);
    expect(m.priActive).toBe(true);
    expect(m.meta).toMatchObject({ percentLabel: '100%', flagLabel: '任选', zy: 0 });
    expect(m.miniNum).toMatchObject({ text: '优先志愿', title: '任选' });
    const active = m.chain.filter((n) => n.active);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ pri: true, label: '优先' });
  });

  it('▲▼ 禁用并给「教务显示优先志愿」title（不猜 1-3、不改档）', () => {
    const m = courseCardModel(input(marked(), { allCourses: [poolPri()] }));
    expect(m.zyUp).toBe(false);
    expect(m.zyDown).toBe(false);
    expect(m.zyUpTitle).toBe('教务显示优先志愿，暂不支持在此改档');
    expect(m.zyDownTitle).toBe('教务显示优先志愿，暂不支持在此改档');
  });

  it('无优先通道数据 → 不编造 3 志愿概率（meta 无数据），zyPri 仍成立', () => {
    const plain = course({ code: 'A', seq: '01', selected: true, zy: 0, zyPri: true, typeCode: '007', typeLabel: '任选' });
    const m = courseCardModel(input(plain, { allCourses: [plain] }));
    expect(m.zyPri).toBe(true);
    expect(m.priActive).toBe(false);
    expect(m.meta.label).toBe('无数据');
    expect(m.selZyDisp).toBe(0);
    expect(m.miniNum!.text).toBe('优先志愿');
  });
});

describe('courseCardModel · 折叠行数字', () => {
  it('已选：显志愿档，缺档回退类型名', () => {
    const m = courseCardModel(input(course({ selected: true, zy: 2, typeLabel: '必修' })));
    expect(m.miniNum).toEqual({ text: '第2志愿', color: '#07a150', title: '必修' });
    const noZy = courseCardModel(input(course({ selected: true, zy: 0, typeLabel: '必修' })));
    expect(noZy.miniNum).toEqual({ text: '必修', color: '#07a150', title: '' });
    expect(noZy.selZyDisp).toBe(0);
  });
});

describe('courseCardModel · 冲突摘要', () => {
  const spans = buildPreviewSpans([course({ code: 'B', seq: '01', name: '乙课', time: '1-2(1-8周)' })], []);

  it('命中 → 列表 + 折叠行首条明示（+N）', () => {
    const m = courseCardModel(input(course({ time: '1-2(1-8周)' }), { conflictSpans: spans }));
    expect(m.conflicts).toEqual([{ name: '乙课', day: '周一', slot: '2大节' }]);
    expect(m.conflictMini).toEqual({ label: '冲突 周一2大节 乙课', title: '时间冲突：周一2大节 与「乙课」' });
  });

  it('周次不相交 → 不报（1-8 周 vs 9-16 周）', () => {
    const m = courseCardModel(input(course({ time: '1-2(9-16周)' }), { conflictSpans: spans }));
    expect(m.conflicts).toEqual([]);
    expect(m.conflictMini).toBeNull();
  });

  it('空时段表 → 短路不报', () => {
    expect(courseCardModel(input(course())).conflicts).toEqual([]);
    expect(courseCardModel(input(course())).conflictMini).toBeNull();
  });
});

describe('courseCardModel · 志愿可调性与小字', () => {
  it('志愿可调：2 志愿可升，1 志愿不可升、3 志愿不可降', () => {
    const up = courseCardModel(input(course({ selected: true, zy: 2 })));
    expect(up.zyUp).toBe(true);
    expect(up.zyUpTitle).toBe('升为第1志愿');
    const first = courseCardModel(input(course({ selected: true, zy: 1 })));
    expect(first.zyUp).toBe(false);
    expect(first.zyUpTitle).toBe('');
    const last = courseCardModel(input(course({ selected: true, zy: 3 })));
    expect(last.zyDown).toBe(false);
    expect(last.zyDownTitle).toBe('');
  });

  it('小字 = 教师 · 课序 · 时间档；无大节回退原始时间串', () => {
    const m = courseCardModel(input(course({ teacher: '张三', seq: '01', time: '1-2(1-8周)' })));
    expect(m.subText).toBe('张三 · 01课序 · 周一·2大节(1-8周)');
    const raw = courseCardModel(input(course({ time: '待定' })));
    expect(raw.subText).toBe('01课序 · 待定');
  });

  it('来源标签随课号', () => {
    expect(courseCardModel(input(course({ code: 'A' }))).origins).toBe('');
  });
});
