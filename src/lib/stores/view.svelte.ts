// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 课表视图偏好：隐藏周六/周日列（按学期记忆）
// 只决定「画不画这一列」：轴范围按可见天重算，但「时间未定」列表与冲突检测
// 仍用全量数据（隐藏不是忽略）。启动期由 launch 在 SEM 确定后水合一次。
// ═══════════════════════════════════════════════════════════════
import { TAG } from '../core/constants';
import { K, store } from '../storage/store';
import { session } from './session.svelte.ts';

export type HideDay = 'sat' | 'sun';

/** 视图状态（组件直接读；默认都关闭 = 老行为） */
export const view = $state({
  hideSat: false,
  hideSun: false,
});

/** 持久化形状：{ sem, sat, sun }（学期隔离；旧版本没有这个键 = 缺失即默认）。
 *  DATA_VER 不递增（ADR 0005 防御读豁免）：形态不合即当默认关闭，首写即覆写，
 *  丢弃只损失一个开关记忆，无正确性损失。 */
interface HideWeekendShape {
  sem: string;
  sat: boolean;
  sun: boolean;
}

/** 形态校验：只认 {sem:string(非空), sat:boolean, sun:boolean}；
 *  数组/字符串/null/缺字段/半截形态一概弃用（坏形态回落默认，不抛错） */
function parseHideWeekend(v: unknown): HideWeekendShape | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.sem !== 'string' || !o.sem) return null;
  if (typeof o.sat !== 'boolean' || typeof o.sun !== 'boolean') return null;
  return { sem: o.sem, sat: o.sat, sun: o.sun };
}

/** 启动期水合（launch 在 SEM 确定后调用一次）：sem 不匹配视为默认关闭 */
export async function loadViewPrefs(): Promise<void> {
  const raw = await store.get<unknown>(K.hideWeekend).catch((e: unknown) => {
    console.warn(TAG, 'hideWeekend 读取失败，按默认关闭:', e);
    return undefined;
  });
  const parsed = parseHideWeekend(raw);
  if (parsed && session.SEM && parsed.sem === session.SEM) {
    view.hideSat = parsed.sat;
    view.hideSun = parsed.sun;
    return;
  }
  view.hideSat = false;
  view.hideSun = false;
}

/** 切换某天隐藏：先改内存（UI 立即响应）再持久化。
 *  写失败只 console.warn（纯视图偏好，不弹 toast），内存态保留——用户在手里按下的
 *  开关不自己跳回去；下次成功写入即自愈。 */
export function setHideWeekend(day: HideDay, on: boolean): void {
  if (day === 'sat') view.hideSat = on;
  else view.hideSun = on;
  const payload: HideWeekendShape = { sem: session.SEM, sat: view.hideSat, sun: view.hideSun };
  void store.set(K.hideWeekend, payload).catch((e: unknown) => {
    console.warn(TAG, 'hideWeekend 保存失败:', e);
  });
}
