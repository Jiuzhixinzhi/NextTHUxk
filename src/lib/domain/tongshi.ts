// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 四大通识课组识别（纯函数）：教务原值 → 课组
// 教务搜索表的「通识课组」列（api/search.ts cell(18)）有两种历史形态：TS1–TS4
// 代码 与「人文课组」中文全称；同一格还可能混排多组（旧版 render.js 用
// `/\bTS\d+\b/` + `includes(标签)` 双认，是两种形态并存的实锤）。筛选
// （stores/search）与卡片标签（CourseCard）共用本模块：认不出就 null，绝不猜。
// ═══════════════════════════════════════════════════════════════

/** 通识课组：key=教务代码 · full=全称（标签 title）· short=卡片短名 */
export interface TongshiGroup {
  key: string;
  full: string;
  short: string;
}

/** 四大通识课组（顺序即教务代码序，也是同一位置并列时的优先序） */
export const TONGSHI_GROUPS: readonly TongshiGroup[] = [
  { key: 'TS1', full: '人文课组', short: '人文' },
  { key: 'TS2', full: '社科课组', short: '社科' },
  { key: 'TS3', full: '艺术课组', short: '艺术' },
  { key: 'TS4', full: '科学课组', short: '科学' },
];

// ─── 识别 ─────────────────────────────────────────────────────

/** 该组在本串里 TS 代码的起始下标（无命中 -1）：大小写不敏感；代码前不得粘着
 *  字母数字（`XTS1` 不算），后不得紧跟数字（`TS10` 不是 `TS1`） */
function codeIndex(text: string, g: TongshiGroup): number {
  const m = new RegExp('(?:^|[^a-z0-9])' + g.key.toLowerCase() + '(?![0-9])', 'i').exec(text);
  // m[0] 含 0 或 1 个前导分隔字符：命中起点 + (命中长度 − 代码长度) = 代码起点
  return m ? m.index + m[0]!.length - g.key.length : -1;
}

/** 该组在本串里的最早命中下标（全称/短名子串 或 TS 代码；无命中 -1） */
function groupIndex(text: string, g: TongshiGroup): number {
  const hits = [text.indexOf(g.full), text.indexOf(g.short), codeIndex(text, g)].filter(i => i >= 0);
  return hits.length ? Math.min(...hits) : -1;
}

/**
 * 原值 → 课组（认不出 null）。trim 后兼容：
 * `TS1` / `ts1` / `人文课组` / `人文` 以及混排串（`TS2、社科课组` 取最先出现的组）。
 * `通识选修课`、空串、未知值一律 null——不做 `includes('课组')` 式模糊判定：
 * 说明文字里出现「课组」不代表这门课有通识归属。
 */
export function tongshiGroupOf(value?: string | null): TongshiGroup | null {
  const text = (value || '').trim();
  if (!text) return null;
  let hit: TongshiGroup | null = null;
  let at = -1;
  for (const g of TONGSHI_GROUPS) {
    const i = groupIndex(text, g);
    if (i >= 0 && (at < 0 || i < at)) {
      hit = g;
      at = i;
    }
  }
  return hit;
}
