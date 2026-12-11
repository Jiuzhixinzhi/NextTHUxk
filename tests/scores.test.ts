// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 教务评教分数（校评）纯函数测试
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import { lowScoreCount, normTeacherTokens, scoreBuckets, scoreKey, scoreLv, scoreOfRow, slimScores } from '../src/lib/domain/scores';

describe('scoreOfRow（fs1..fs7 频数 → 均分/人数/分档）', () => {
  it('示例行：仅 fs7=13 → 均分 7 · 13 人', () => {
    const e = scoreOfRow({ fs1: 0, fs2: 0, fs3: 0, fs4: 0, fs5: 0, fs6: 0, fs7: 13 });
    expect(e).toEqual({ avg: 7, count: 13, f: [0, 0, 0, 0, 0, 0, 13] });
  });

  it('混合频数加权平均（Σi×fsi/Σfsi）', () => {
    const e = scoreOfRow({ fs5: 1, fs6: 1, fs7: 2 });
    expect(e).toEqual({ avg: 6.25, count: 4, f: [0, 0, 0, 0, 1, 1, 2] });
  });

  it('全 0 / 缺字段 / 空行 → null', () => {
    expect(scoreOfRow({ fs1: 0, fs2: 0, fs3: 0, fs4: 0, fs5: 0, fs6: 0, fs7: 0 })).toBeNull();
    expect(scoreOfRow({})).toBeNull();
    expect(scoreOfRow(null)).toBeNull();
    expect(scoreOfRow(undefined)).toBeNull();
  });

  it('字符串数字可解析、非数值/字段兜底 0', () => {
    expect(scoreOfRow({ fs6: '3', fs7: null, fs1: 'x' })).toEqual({ avg: 6, count: 3, f: [0, 0, 0, 0, 0, 3, 0] });
  });

  it('均分保留 2 位小数', () => {
    expect(scoreOfRow({ fs6: 1, fs7: 1 })).toEqual({ avg: 6.5, count: 2, f: [0, 0, 0, 0, 0, 1, 1] });
    expect(scoreOfRow({ fs5: 2, fs6: 1, fs7: 1 })).toEqual({ avg: 5.75, count: 4, f: [0, 0, 0, 0, 2, 1, 1] });
  });

  it('f 恒为长度 7 的数组（index0 = 1 分），缺字段/负数按 0', () => {
    const e = scoreOfRow({ fs3: 2, fs7: 5 })!;
    expect(e.f).toHaveLength(7);
    expect(e.f).toEqual([0, 0, 2, 0, 0, 0, 5]);
    // f 逐位求和 = count（缓存 f 与人数同源，防止两套口径漂移）
    expect(e.f!.reduce((s, n) => s + n, 0)).toBe(e.count);
    const bad = scoreOfRow({ fs2: -3, fs4: 1 })!; // 负数非法 → 按 0，不参与均分
    expect(bad).toEqual({ avg: 4, count: 1, f: [0, 0, 0, 1, 0, 0, 0] });
  });
});

describe('scoreKey（课号×教师检索键）', () => {
  it('教师 token 顺序无关、分隔符归一', () => {
    expect(scoreKey('30020912', '汤彬')).toBe('30020912\u0001汤彬');
    expect(scoreKey('1', '张三, 李四')).toBe(scoreKey('1', '李四、张三'));
    expect(scoreKey('1', '张三；李四')).toBe(scoreKey('1', '张三/李四'));
  });

  it('空教师 → 空 token 集（键仍唯一）', () => {
    expect(scoreKey('1', '')).toBe('1\u0001');
    expect(scoreKey('1', '  ')).toBe('1\u0001');
  });

  it('NFKC 归一 + 完整 token 集合（子集不误命中）', () => {
    expect(normTeacherTokens(' 张三 ／ 王五 ')).toEqual(['张三', '王五']);
    expect(scoreKey('1', '张三, 王五')).not.toBe(scoreKey('1', '张三'));
  });
});

describe('slimScores', () => {
  it('同课不同教师 → 不同键（各自分数独立）', () => {
    const cache = slimScores(
      {
        total: 2,
        rows: [
          { kch: '1', jsm: '张三', fs7: 10 },
          { kch: '1', jsm: '李四', fs5: 4 },
        ],
      },
      '2026-2027-1',
      1000,
    );
    expect(Object.keys(cache.map)).toHaveLength(2);
    expect(cache.map[scoreKey('1', '张三')]).toEqual({ a: 7, n: 10, f: [0, 0, 0, 0, 0, 0, 10] });
    expect(cache.map[scoreKey('1', '李四')]).toEqual({ a: 5, n: 4, f: [0, 0, 0, 0, 4, 0, 0] });
  });

  it('同课同师多行 → 按人数加权合并', () => {
    const cache = slimScores(
      {
        rows: [
          { kch: '1', jsm: '张三', fs6: 1 },
          { kch: '1', jsm: '张三', fs7: 1 },
        ],
      },
      's',
      1000,
    );
    expect(Object.keys(cache.map)).toHaveLength(1);
    expect(cache.map[scoreKey('1', '张三')]).toEqual({ a: 6.5, n: 2, f: [0, 0, 0, 0, 0, 1, 1] });
  });

  it('同课同师多行 → f 逐位相加（分档不丢行）', () => {
    const cache = slimScores(
      {
        rows: [
          { kch: '1', jsm: '张三', fs1: 1, fs3: 2, fs7: 3 },
          { kch: '1', jsm: '张三', fs3: 1, fs4: 2, fs7: 1 },
        ],
      },
      's',
      1000,
    );
    const e = cache.map[scoreKey('1', '张三')]!;
    expect(e.f).toEqual([1, 0, 3, 2, 0, 0, 4]);
    expect(e.n).toBe(10);
    expect(e.f!.reduce((s, n) => s + n, 0)).toBe(e.n);
  });

  it('联合授课行（jsm 含多师）整体为键；缺 kch / 全 0 行剔除；带版本与学期', () => {
    const cache = slimScores(
      {
        total: 3,
        rows: [
          { kch: '30020912', kcm: 'STEAM美育基础', jsm: '汤彬', fs7: 13, kkdwmc: '建筑学院' },
          { kch: '2', jsm: '张三,李四', fs1: 1 },
          { kch: '', fs1: 1 },
          { kch: '10000001' },
        ],
      },
      '2026-2027-1',
      1000,
    );
    expect(cache.v).toBe(3); // v3：map 值增 f（7 档人数），旧缓存不匹配即重拉
    expect(cache.sem).toBe('2026-2027-1');
    expect(Object.keys(cache.map)).toHaveLength(2);
    expect(cache.map[scoreKey('30020912', '汤彬')]).toEqual({ a: 7, n: 13, f: [0, 0, 0, 0, 0, 0, 13] });
    expect(cache.map[scoreKey('2', '张三,李四')]).toEqual({ a: 1, n: 1, f: [1, 0, 0, 0, 0, 0, 0] });
  });

  it('非对象 / 无 rows / 坏行 → 空表', () => {
    expect(slimScores(null, 'x', 1000).map).toEqual({});
    expect(slimScores('bad', 'x', 1000).map).toEqual({});
    expect(slimScores({}, 'x', 1000).map).toEqual({});
    expect(slimScores({ rows: [null, 'x', 1] }, 'x', 1000).map).toEqual({});
  });
});

describe('scoreLv（7 分制档位）', () => {
  it('阈值边界：≥6.5 hi / ≥5.5 good / ≥4 mid / <4 bad', () => {
    expect(scoreLv(7)).toBe('lv-hi');
    expect(scoreLv(6.5)).toBe('lv-hi');
    expect(scoreLv(6.49)).toBe('lv-good');
    expect(scoreLv(5.5)).toBe('lv-good');
    expect(scoreLv(4)).toBe('lv-mid');
    expect(scoreLv(3.9)).toBe('lv-bad');
  });
});

describe('scoreBuckets（7 档人数防御读）', () => {
  it('缺省 / 非数组 / 空数组 → 全 0 的 7 元数组', () => {
    expect(scoreBuckets()).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(scoreBuckets([])).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(scoreBuckets(undefined)).toHaveLength(7);
  });

  it('正常数组原样（index0 = 1 分）；超长截断、缺位补 0', () => {
    expect(scoreBuckets([4, 8, 13, 9, 18, 30, 46])).toEqual([4, 8, 13, 9, 18, 30, 46]);
    expect(scoreBuckets([1, 2])).toEqual([1, 2, 0, 0, 0, 0, 0]);
    expect(scoreBuckets([1, 2, 3, 4, 5, 6, 7, 8, 9])).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('lowScoreCount（低分人数 = ≤max 分各档之和）', () => {
  const f = [4, 8, 13, 9, 18, 30, 46]; // 1 分 4 人 … 7 分 46 人

  it('默认 ≤3 分：1+2+3 档 = 25 人', () => {
    expect(lowScoreCount(f)).toBe(25);
  });

  it('max 可选：1 档 / 4 档 / 全 7 档', () => {
    expect(lowScoreCount(f, 1)).toBe(4);
    expect(lowScoreCount(f, 4)).toBe(34);
    expect(lowScoreCount(f, 7)).toBe(f.reduce((s, n) => s + n, 0));
  });

  it('f 缺省 → 0；max 越界夹取到 0…7', () => {
    expect(lowScoreCount(undefined)).toBe(0);
    expect(lowScoreCount(f, 0)).toBe(0);
    expect(lowScoreCount(f, 99)).toBe(128);
    expect(lowScoreCount(f, -1)).toBe(0);
  });
});
