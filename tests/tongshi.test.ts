// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 通识课组识别测试（TS 代码 / 中文全称 / 短名 / 混排 / 认不出即 null）
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import { TONGSHI_GROUPS, tongshiGroupOf } from '../src/lib/domain/tongshi';

/** 只比较组代码：筛选（stores/search）就按 key 比对 */
const keyOfValue = (v?: string | null) => tongshiGroupOf(v)?.key ?? null;

describe('TONGSHI_GROUPS（四大课组定义，筛选与卡片标签共用）', () => {
  it('四组：代码/全称/短名一一对应', () => {
    expect(TONGSHI_GROUPS.map(g => [g.key, g.full, g.short])).toEqual([
      ['TS1', '人文课组', '人文'],
      ['TS2', '社科课组', '社科'],
      ['TS3', '艺术课组', '艺术'],
      ['TS4', '科学课组', '科学'],
    ]);
  });
});

describe('tongshiGroupOf（教务原值 → 课组）', () => {
  it('TS 代码形态：大小写均识别', () => {
    expect(keyOfValue('TS1')).toBe('TS1');
    expect(keyOfValue('ts2')).toBe('TS2');
    expect(keyOfValue('Ts3')).toBe('TS3');
    expect(keyOfValue('ts4')).toBe('TS4');
  });

  it('中文全称形态：四种组名', () => {
    expect(tongshiGroupOf('人文课组')).toEqual({ key: 'TS1', full: '人文课组', short: '人文' });
    expect(keyOfValue('社科课组')).toBe('TS2');
    expect(keyOfValue('艺术课组')).toBe('TS3');
    expect(keyOfValue('科学课组')).toBe('TS4');
  });

  it('中文短名形态：人文/社科/艺术/科学', () => {
    expect(keyOfValue('人文')).toBe('TS1');
    expect(keyOfValue('社科')).toBe('TS2');
    expect(keyOfValue('艺术')).toBe('TS3');
    expect(keyOfValue('科学')).toBe('TS4');
  });

  it('trim 容忍前后空白', () => {
    expect(keyOfValue('  人文课组 \n')).toBe('TS1');
    expect(keyOfValue('\tts2 ')).toBe('TS2');
  });

  it('混排串取最先出现的组', () => {
    expect(keyOfValue('TS2、社科课组')).toBe('TS2');
    expect(keyOfValue('人文课组、TS3')).toBe('TS1');
    expect(keyOfValue('通识 TS4 科学课组')).toBe('TS4');
    expect(keyOfValue('TS1人文课组')).toBe('TS1');
  });

  it('说明文字/空值/未知值一律 null（不做 includes("课组") 式误判）', () => {
    expect(tongshiGroupOf('通识选修课')).toBeNull();
    expect(tongshiGroupOf('通识')).toBeNull();
    expect(tongshiGroupOf('通识课程')).toBeNull();
    expect(tongshiGroupOf('')).toBeNull();
    expect(tongshiGroupOf('   ')).toBeNull();
    expect(tongshiGroupOf(null)).toBeNull();
    expect(tongshiGroupOf(undefined)).toBeNull();
    expect(tongshiGroupOf('TS5')).toBeNull();
    expect(tongshiGroupOf('TS9、TS0')).toBeNull();
    expect(tongshiGroupOf('核心课')).toBeNull();
  });

  it('代码边界：TS10 不是 TS1，XTS1 不算', () => {
    expect(tongshiGroupOf('TS10')).toBeNull();
    expect(tongshiGroupOf('XTS1')).toBeNull();
    // 紧邻中文/分隔符仍认（教务格里的常见混排）
    expect(keyOfValue('TS1（人文）')).toBe('TS1');
  });

  it('筛选等价：原值两种形态都能按 TS 代码命中', () => {
    const ts1 = ['TS1', 'ts1', '人文课组', '人文'];
    for (const v of ts1) expect(tongshiGroupOf(v)?.key).toBe('TS1');
  });
});
