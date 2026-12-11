// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 教务评教分数（校评）纯函数
// 端点数据 cm=xgpg_qbkcmycdzbData（全校课程评教成绩单分布，满分 7）：
//   行含 kch/jsm → 粒度为 课号×授课教师（同课不同师分数不同）：
//   avg = Σ(i×fsi)/Σfsi · count = Σfsi · 检索键 = kch + 教师token集合
// ═══════════════════════════════════════════════════════════════
import type { ScoreEntry } from './types';

/** 缓存结构版本（结构演进时递增，不匹配即弃缓存重拉）；v3：map 值增 f（7 档人数） */
export const SCORE_VER = 3;

/** 学期评教 slim 缓存（存储键 K.semScore；学期绑定：换学期即失效重拉） */
export interface SemScoreCache {
  v: number;
  sem: string;
  ts: number;
  /** scoreKey(kch, 教师) → { a: 均分(7分制) · n: 参评人数 · f: 7 档人数（index0=1 分，旧条目缺省） } */
  map: Record<string, { a: number; n: number; f?: number[] }>;
}

/** 教师归一化 token（NFKC + 分隔符切分）——与社区点评同款口径 */
export function normTeacherTokens(s: string): string[] {
  return String(s || '')
    .normalize('NFKC')
    .split(/[,，、;；/\s]+/)
    .map(x => x.trim())
    .filter(Boolean);
}

/** 评教检索键：课号 + 教师token集合（排序拼接，顺序无关） */
export function scoreKey(kch: string, teacher: string): string {
  return kch.trim() + '\u0001' + normTeacherTokens(teacher).slice().sort().join('\u0002');
}

/** 单行 fs1..fs7 频数 → { avg, count, f }；全 0 / 缺字段 / 非法行 → null（不入表）。
 *  f = 7 档人数（index0 = 1 分；缺字段/非数值/负数一律按 0），供悬停逐档分布直接读。 */
export function scoreOfRow(row: Record<string, unknown> | null | undefined): ScoreEntry | null {
  const f: number[] = [];
  let sum = 0;
  let count = 0;
  for (let i = 1; i <= 7; i++) {
    const v = Number(row ? row['fs' + i] : 0) || 0;
    const n = v > 0 ? v : 0;
    f.push(n);
    sum += n * i;
    count += n;
  }
  if (count <= 0) return null;
  return { avg: Math.round((sum / count) * 100) / 100, count, f };
}

/** 同键两行的 7 档人数逐位相加；任一侧无 f（旧缓存条目）→ 以有 f 的一侧为准 */
function mergeBuckets(a: number[] | undefined, b: number[] | undefined): number[] | undefined {
  if (!a) return b ? b.slice() : undefined;
  if (!b) return a.slice();
  return a.map((v, i) => v + (b[i] ?? 0));
}

/** 全量评教 JSON（{ total, rows: [...] }）→ slim 缓存（纯函数；同键多行按人数加权合并）。
 *  ts 由调用方注入——原内嵌 Date.now() 使纯函数不可复现/不可测（B3 顺带加固）。 */
export function slimScores(raw: unknown, sem: string, ts: number): SemScoreCache {
  const rows = raw && typeof raw === 'object' ? (raw as { rows?: unknown }).rows : null;
  const map: SemScoreCache['map'] = {};
  if (Array.isArray(rows)) {
    for (const it of rows) {
      if (!it || typeof it !== 'object') continue;
      const row = it as Record<string, unknown>;
      const kch = String(row.kch || '').trim();
      if (!kch) continue;
      const e = scoreOfRow(row);
      if (!e) continue;
      const key = scoreKey(kch, String(row.jsm || ''));
      const prev = map[key];
      if (prev) {
        // 同键多行（同课同师多条上报）：按人数加权合并；f 逐位相加（旧条目无 f 时以新条目为准）
        const n = prev.n + e.count;
        map[key] = { a: Math.round(((prev.a * prev.n + e.avg * e.count) / n) * 100) / 100, n, f: mergeBuckets(prev.f, e.f) };
      } else {
        map[key] = { a: e.avg, n: e.count, f: e.f };
      }
    }
  }
  return { v: SCORE_VER, sem, ts, map };
}

/** 7 分制档位（与社区 5 分制徽章同色系：绿/蓝/橙/红） */
export type ScoreLv = 'lv-hi' | 'lv-good' | 'lv-mid' | 'lv-bad';
export function scoreLv(avg: number): ScoreLv {
  return avg >= 6.5 ? 'lv-hi' : avg >= 5.5 ? 'lv-good' : avg >= 4 ? 'lv-mid' : 'lv-bad';
}

/** 7 档人数（防御读）：长度固定 7，index0 = 1 分 … index6 = 7 分；
 *  缺省 / 非数组 / 非法项一律按 0（组件与分析函数都只经此归一，不直接碰 ScoreEntry.f）。 */
export function scoreBuckets(f?: number[]): number[] {
  const out = [0, 0, 0, 0, 0, 0, 0];
  if (!Array.isArray(f)) return out;
  for (let i = 0; i < 7; i++) {
    const v = Number(f[i]) || 0;
    out[i] = v > 0 ? v : 0;
  }
  return out;
}

/** 低分人数 = 前 max 档（默认 ≤3 分，即 1/2/3 分）合计；f 缺省 → 0 */
export function lowScoreCount(f?: number[], max = 3): number {
  const b = scoreBuckets(f);
  const n = Math.min(Math.max(Math.trunc(max) || 0, 0), 7);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += b[i]!;
  return sum;
}
