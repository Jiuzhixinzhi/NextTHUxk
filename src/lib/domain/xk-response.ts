// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 教务写响应分派（纯函数：通知解析 / 成功 / 拒绝 / 未确认）
// 为什么先看 showMsg 通知：changeZY 的成功页正文常驻「您的选课学分上限为…」
// 模板，整页跑拒绝字典必然把成功判成失败（用户实锤：点▲服务端已改成功，
// 前端却报失败且不刷新）。故成功/拒绝都只看服务端通知；通知缺失才回退整页
// ——changeZY 例外：页面模板文本无法说明调整结果，缺通知即 unknown，交给
// 轮询回读已选表的权威志愿格。
// 另含表单页取数（课序原始拼写）与轮询结果的纯判定，供 vitest 直测。
// ═══════════════════════════════════════════════════════════════

export interface XkResult {
  ok: boolean;
  msg: string;
  /** 服务端已接受本次提交（ok 的前置；unknown 时可能为假失败，调用方应回读确认） */
  submitted?: boolean;
  /** 响应无法判定是否落库（可能已提交）：调用方不得直接报失败，须轮询/回读 */
  unknown?: boolean;
  /** 服务端通知原文（诊断用，勿直接上屏；已去标签/压空白，≤500 字） */
  notice?: string;
}

/** 写请求种类：决定成功串口径与「能否用整页兜底判拒绝」 */
export type XkRequestKind = 'submit' | 'drop' | 'queue' | 'changeZY';

/** 业务拒绝字典（OneTHU 实证扩充，xk-1.5.1）：只在「通知缺失」时才允许回退整页 */
export const REJECT_RE =
  /时间冲突|上课时间冲突|先修|不符合|不允许|无法选课|选课失败|提交失败|余量不足|课余量不足|人数已满|已选满|请先|验证码|超出|达不到|不满足|存在冲突|已选过|重复选课|操作被拒绝|被拒绝|失败|上限|已选课程学分/;

/** 失败表态（通知里出现即明确失败；不看整页） */
const FAILURE_RE = /未(?:能)?(?:选课|加入队列|修改志愿|调整志愿)?成功|不成功|没成功|失败|无法|不能|不允许|拒绝|令牌.{0,20}失效/;

/** 非 changeZY 的既有成功串（保持原口径） */
const GENERIC_SUCCESS_RE = /加入队列成功|选课成功/;

/** changeZY 明确成功（只认通知/alert） */
const VOL_SUCCESS_RE = /(?:修改|调整)志愿成功|志愿(?:修改|调整)成功|成功(?:修改|调整)志愿|^操作成功[。！!]?$/;

/** showMsg("…") / showMsg('…')：教务结果提示（教务页面统一出口） */
const NOTICE_RE = /\bshowMsg\s*\(\s*(?:"([^"\r\n]{1,500})"|'([^'\r\n]{1,500})')\s*\)/gi;
/** alert("…") / alert('…')：旧页面只给 alert 时的兜底 */
const ALERT_RE = /alert\s*\(\s*(?:"([^"\r\n]{2,200})"|'([^'\r\n]{2,200})')\s*\)/gi;

const cleanText = (s: string): string =>
  s
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function messagesOf(re: RegExp, respText: string): string[] {
  const out: string[] = [];
  // 每次新建正则（lastIndex 状态不跨调用），collect 全部调用再择优
  const rx = new RegExp(re.source, re.flags);
  let m: RegExpExecArray | null;
  while ((m = rx.exec(respText || '')) !== null) {
    const text = cleanText(m[1] ?? m[2] ?? '');
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/** 通知列表（showMsg 全部调用，去重、按出现顺序） */
export function noticesOf(respText: string): string[] {
  return messagesOf(NOTICE_RE, respText);
}

/** alert 列表（旧页面兜底） */
export function alertsOf(respText: string): string[] {
  return messagesOf(ALERT_RE, respText);
}

/** 主通知：优先「表态」的一条（成功/失败字样），否则第一条。
 *  页面模板类通知（如学分上限说明）不得抢占真正的结果通知。 */
function primaryNotice(notices: readonly string[], alerts: readonly string[]): string {
  const all = [...notices, ...alerts];
  return all.find(t => VOL_SUCCESS_RE.test(t) || GENERIC_SUCCESS_RE.test(t) || FAILURE_RE.test(t)) ?? all[0] ?? '';
}

/** 排队二次确认页：需要从本页取新 token 再 POST 一次（saveBksKcDl） */
export function isQueueConfirmPage(respText: string): boolean {
  return (respText || '').includes('是否排队') && (respText || '').includes('saveBksKcDl');
}

/** 响应文本 + 请求种类 → 结果判定（纯函数，无 IO）。
 *  - changeZY：只认通知/alert；成功走 VOL_SUCCESS_RE，拒绝只看该通知文本，
 *    都不命中即 unknown（成功页模板/整页注释不得当判据）。
 *  - 其余：通知明确失败时不再认页面成功串；拒绝优先看通知，通知缺失才回退整页。 */
export function dispatchXkResponse(respText: string, kind: XkRequestKind): XkResult {
  const notices = noticesOf(respText);
  const alerts = alertsOf(respText);
  const notice = primaryNotice(notices, alerts);

  if (kind === 'changeZY') {
    if (!notice) return { ok: false, submitted: false, unknown: true, msg: '教务未返回明确的志愿调整结果' };
    const msg = notice.slice(0, 120);
    if (FAILURE_RE.test(notice) || REJECT_RE.test(notice)) return { ok: false, submitted: false, msg, notice };
    if (VOL_SUCCESS_RE.test(notice)) return { ok: true, submitted: true, msg, notice };
    return { ok: false, submitted: false, unknown: true, msg, notice };
  }

  // 非 changeZY：通知缺失才回退整页判拒绝（通知在手时只对它判，避免模板误伤）
  const rejectText = notice || respText;
  const failedNotice = !!notice && FAILURE_RE.test(notice);
  if (!failedNotice) {
    if (respText.includes('加入队列成功')) return { ok: true, submitted: true, msg: '已加入候补队列', notice: notice || undefined };
    if (respText.includes('选课成功')) return { ok: true, submitted: true, msg: '选课成功', notice: notice || undefined };
  }
  if (failedNotice || REJECT_RE.test(rejectText)) {
    const plain = cleanText(rejectText);
    const snippet = (plain.match(/[^ ]{0,20}(?:冲突|先修|不符合|不允许|无法|失败|不足|已满|超出|请先|验证码|拒绝)[^ ]{0,30}/) || [])[0];
    return {
      ok: false,
      submitted: false,
      msg: (notice || alerts[0] || snippet || '选课被教务拒绝').trim().slice(0, 120),
      notice: notice || undefined,
    };
  }
  return {
    ok: false,
    submitted: false,
    unknown: true,
    msg: notice || alerts[0] || '响应无法识别：' + cleanText(respText).slice(0, 80),
    notice: notice || undefined,
  };
}

/** 志愿调整轮询结论（纯函数）：只认教务已选表的权威志愿格读数。
 *  - 读到优先档 → 明确失败（优先行暂不支持在此改回 1-3，不猜服务端行为）；
 *  - 读数命中目标 → 成功；读到别的档位 → 明确「未确认」并带当前档位；
 *  - 什么也没读到 → unknown（假失败/页面异常皆可能，提示刷新核对）。 */
export function volunteerChangeResult(input: { observed: number; targetZy: number; sawPri: boolean }): XkResult {
  if (input.sawPri) return { ok: false, msg: '教务显示为优先志愿，暂不支持在此改回 1-3' };
  if (input.observed > 0 && input.observed === input.targetZy) return { ok: true, msg: '志愿已调整为第' + input.targetZy + '志愿' };
  if (input.observed > 0) return { ok: false, msg: '志愿调整未确认，教务当前显示第' + input.observed + '志愿' };
  return { ok: false, unknown: true, msg: '暂未读到教务结果，请刷新核对' };
}

/** 已选表一行凭据 `SEM;课号;课序;`（删除 radio 的 value）→ 该课在教务侧的课序
 *  原始拼写。各页课序前导零不一致（'01' vs '1'），changeZY 按课号+课序定位，
 *  必须用教务自己渲染的拼写。找不到/多值（歧义）→ ''（调用方沿用传入拼写）。 */
export function selectedRowSeqFromPage(html: string, sem: string, code: string): string {
  if (!sem || !code) return '';
  const found = new Set<string>();
  const rx = /value="([^"]{1,160})"/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(html || '')) !== null) {
    const parts = m[1]!.split(';');
    if (parts.length < 3) continue;
    if (parts[0] !== sem || parts[1] !== code) continue;
    const seq = (parts[2] || '').trim();
    if (!/^[A-Za-z0-9]{1,8}$/.test(seq)) continue;
    found.add(seq);
  }
  return found.size === 1 ? [...found][0]! : '';
}
