// ═══════════════════════════════════════════════════════════════
// NextTHUxk — records 层解析测试：dlSearch 候补表幽灵行过滤 + 已选表志愿格（优先志愿）
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it, vi } from 'vitest';
import { parseDlRows, selectedCourseFromCells } from '../src/lib/api/records';

const row = (cls: string, tds: string[]) =>
  `<tr class="${cls}">${tds.map(t => `<td>${t}</td>`).join('')}</tr>`;

/** 已选表 HTML 夹具 → td 文本（与 fetchSelectedCourses 提取口径一致；DOMParser 在 node 不可用） */
const cellsOf = (html: string): string[] =>
  [...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]!.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim());

/** 已选表一行：列序取 2026-2027-1 之前的老表（志愿格在 cell(2)）——优先档就出现在这一格 */
const selectedRow = (zyCell: string, extra: Record<number, string> = {}): string => {
  const tds = ['<input type="radio" name="p_del_id">', '任选', zyCell, '3', '法语（第二外国语）', '01', '周四 3-4(1-16周)', '张三', '3'];
  Object.entries(extra).forEach(([i, v]) => {
    tds[Number(i)] = v;
  });
  return row('trr2', tds);
};

describe('parseDlRows', () => {
  it('WL 阶段表头行（trr class + 字面标签）不得解析为课程', () => {
    const html = row('trr1', ['选课属性', '志愿', '课程号', '课程名', '课序号', '队列总人数', '我的位置', '上课时间', '任课教师']);
    expect(parseDlRows(html)).toEqual([]);
  });

  it('表头行与真实数据行并存时只留下真实课', () => {
    const html =
      row('trr1', ['选课属性', '志愿', '课程号', '课程名', '课序号', '队列总人数', '我的位置', '上课时间', '任课教师']) +
      row('trr2', ['必修', '第一志愿', '10720011', '微积分', '1', '30', '5', '1-2(1-16周)', '张三']);
    const out = parseDlRows(html);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      code: '10720011',
      seq: '1',
      name: '微积分',
      teacher: '张三',
      time: '1-2(1-16周)',
      typeLabel: '必修',
      typeCode: '006',
      queueTotal: 30,
      myPos: 5,
      isCandidate: true,
    });
  });

  it('非数字课号或缺名行丢弃；缺课序号回落 0', () => {
    const html =
      row('trr2', ['必修', '第一志愿', '课程号', '微积分', '1', '0', '0', '', '张三']) +
      row('trr2', ['必修', '第一志愿', '10720011', '', '', '0', '0', '', '张三']) +
      row('trr2', ['限选', '第二志愿', '10720012', '线性代数', '', '0', '0', '', '李四']);
    const out = parseDlRows(html);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ code: '10720012', seq: '0', typeCode: '008' });
  });

  it('列数不足 7 的行忽略', () => {
    expect(parseDlRows(row('trr1', ['课程号', '课程名']))).toEqual([]);
  });

  it('实体前缀课号（&nbsp;）解码后仍能解析', () => {
    const html = row('trr2', ['必修', '第一志愿', '&nbsp;10720011', '微积分', '1', '30', '5', '1-2(1-16周)', '张三']);
    const out = parseDlRows(html);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ code: '10720011', name: '微积分' });
  });

  it('外校前缀课号保留；纯字母无数字课号丢弃', () => {
    const html =
      row('trr2', ['任选', '第一志愿', 'PK0001234', '跨校课', '1', '0', '0', '真实钟点', '外校教师']) +
      row('trr2', ['任选', '第一志愿', 'kxh', '模板行', '1', '0', '0', '', '']);
    const out = parseDlRows(html);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ code: 'PK0001234', name: '跨校课' });
  });

  it('越界数字实体不抛异常（该行课号守卫拒收 → 空）', () => {
    const html = row('trr2', ['必修', '第一志愿', '&#x110000;10720011', '微积分', '1', '0', '0', '', '张三']);
    expect(() => parseDlRows(html)).not.toThrow();
    expect(parseDlRows(html)).toEqual([]);
  });

  it('候补表志愿格「优先志愿」→ zyPri:true 且 zy 恒 0（不写 3）', () => {
    const out = parseDlRows(row('trr2', ['任选', '优先志愿', '10720011', '法语', '1', '0', '0', '周四 3-4', '张三']));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ code: '10720011', zy: 0, zyPri: true });
  });
});

describe('已选表 · 志愿格（优先志愿，HTML 夹具）', () => {
  it('志愿格整格「优先志愿」→ zyPri:true、zy 恒 0（不进 missingZy 的上游保证）', () => {
    const c = selectedCourseFromCells('10720011', '1', cellsOf(selectedRow('优先志愿')));
    expect(c).toMatchObject({
      code: '10720011',
      seq: '1',
      name: '法语（第二外国语）',
      teacher: '张三',
      time: '周四 3-4(1-16周)',
      typeLabel: '任选',
      zy: 0,
      zyPri: true,
    });
    // 志愿格不得被当成教师列（教师取 cell(7)）
    expect(c.teacher).not.toContain('优先');
  });

  it('「第1志愿」→ zy:1 且无 zyPri（数值档回归）', () => {
    const c = selectedCourseFromCells('10720011', '1', cellsOf(selectedRow('第1志愿')));
    expect(c.zy).toBe(1);
    expect(c.zyPri).toBeUndefined();
  });

  it('列序漂移：优先格不在 cell(2) 也能认（逐格扫描而非写死列）', () => {
    const html = selectedRow('3', { 2: '3', 3: '优先志愿', 4: '法语（第二外国语）' });
    const c = selectedCourseFromCells('10720011', '1', cellsOf(html));
    expect(c).toMatchObject({ zy: 0, zyPri: true });
  });

  it('备注/说明里的「优先」不误判（只认整格）', () => {
    const html = selectedRow('第2志愿', { 7: '张三', 8: '优先照顾' });
    const c = selectedCourseFromCells('10720011', '1', cellsOf(html));
    expect(c).toMatchObject({ zy: 2 });
    expect(c.zyPri).toBeUndefined();
  });

  it('gridData 权威志愿号优先于志愿格数值，但优先档恒 zy=0（不被 3 污染）', () => {
    const numeric = selectedCourseFromCells('10720011', '1', cellsOf(selectedRow('第1志愿')), { zy: 2, typeCode: '008', typeLabel: '限选' });
    expect(numeric).toMatchObject({ zy: 2, typeCode: '008' });
    // 行内类型格（cell(1)）优先于 gridData 的 typeLabel——既有口径不变
    expect(numeric.typeLabel).toBe('任选');
    const pri = selectedCourseFromCells('10720011', '1', cellsOf(selectedRow('优先志愿')), { zy: 3, typeCode: '007' });
    expect(pri).toMatchObject({ zy: 0, zyPri: true });
  });

  it('未识别的志愿格文案只 warn 一次（只读诊断，不猜）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const html = selectedRow('志愿待定');
      const c1 = selectedCourseFromCells('10720011', '1', cellsOf(html));
      const c2 = selectedCourseFromCells('10720011', '1', cellsOf(html));
      expect(c1).toMatchObject({ zy: 0 });
      expect(c1.zyPri).toBeUndefined();
      expect(c2).toMatchObject({ zy: 0 });
      const hits = warn.mock.calls.filter(args => args.some(a => String(a).includes('志愿待定')));
      expect(hits).toHaveLength(1);
      expect(String(hits[0]!.join(' '))).toContain('未识别的志愿格');
    } finally {
      warn.mockRestore();
    }
  });
});
