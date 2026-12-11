// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 跳转定位分层匹配测试（培养方案/课表/草稿 → 左侧列表定位）
// 身份仲裁：课序会陈旧/缺位，教师才是最高身份；均不命中即放弃，绝不冒认首行。
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import { findJumpTarget } from '../src/lib/domain/jump';
import type { Course } from '../src/lib/domain/types';

const c = (code: string, seq: string, teacher = ''): Course => ({ code, seq, name: code + '·' + seq, teacher });

describe('findJumpTarget · 课号粒度（培养方案 seq=0）', () => {
  it('取同课号第一行（idx 为传入行序，不按全量行序）', () => {
    const rows = [c('B', '1'), c('A', '2'), c('A', '1')];
    const hit = findJumpTarget(rows, { code: 'A', seq: '0' });
    expect(hit?.row).toBe(rows[1]);
    expect(hit?.idx).toBe(1);
    // seq 缺省同样按课号粒度
    expect(findJumpTarget(rows, { code: 'A' })?.row).toBe(rows[1]);
  });

  it('给教师则优先教师命中（不取首行）', () => {
    const rows = [c('A', '01', '张三'), c('A', '02', '李四')];
    expect(findJumpTarget(rows, { code: 'A', seq: '0', teacher: '李四' })?.row).toBe(rows[1]);
  });

  it('教师不在结果里 → 退回同课号首行（课号粒度仍可达）', () => {
    const rows = [c('A', '01', '张三'), c('A', '02', '李四')];
    expect(findJumpTarget(rows, { code: 'A', seq: '0', teacher: '王五' })?.row).toBe(rows[0]);
  });
});

describe('findJumpTarget · 课班粒度分层', () => {
  // 张三两个班（1/3），李四一个班（2）
  const rows = [c('A', '1', '张三'), c('A', '2', '李四'), c('A', '3', '张三')];

  it('① 课号+课序+教师 全信号命中', () => {
    expect(findJumpTarget(rows, { code: 'A', seq: '2', teacher: '李四' })?.row).toBe(rows[1]);
  });

  it('② 教师唯一时认（课序陈旧/缺位也不落空）', () => {
    expect(findJumpTarget(rows, { code: 'A', seq: '9', teacher: '李四' })?.row).toBe(rows[1]);
  });

  it('② 同师多班且课序判不出 → 不冒认首行', () => {
    expect(findJumpTarget(rows, { code: 'A', seq: '9', teacher: '张三' })).toBeNull();
  });

  it('③ 课序兜底（教师缺位/不符也按课序认，旧行为）', () => {
    expect(findJumpTarget(rows, { code: 'A', seq: '3', teacher: '王五' })?.row).toBe(rows[2]);
    expect(findJumpTarget(rows, { code: 'A', seq: '1' })?.row).toBe(rows[0]);
  });

  it('课号不符 / 课序不存在 → null（诚实缺省）', () => {
    expect(findJumpTarget(rows, { code: 'Z', seq: '1' })).toBeNull();
    expect(findJumpTarget(rows, { code: 'A', seq: '8' })).toBeNull();
  });

  it('多师行含查询教师即命中（教师归一/包含口径）', () => {
    const multi = [c('A', '1', '刘烨、王洪川')];
    expect(findJumpTarget(multi, { code: 'A', seq: '1', teacher: '王洪川' })?.row).toBe(multi[0]);
  });
});
