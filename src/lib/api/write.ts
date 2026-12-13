// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 选课/退选/志愿调整写 API
// 一次性 token 链 + 业务拒绝字典 + 轮询确认真实结果（不假成功）。
// 响应判定先取教务 showMsg 通知，再回退整页（changeZY 不回退）；changeVolunteer
// 与选/退同规则：POST 后轮询已选表的权威志愿格确认，不认页面模板文本。
// ═══════════════════════════════════════════════════════════════
import type { Ctx, Flag } from '../domain/types';
import { TAG } from '../core/constants';
import { keyOf, normSeq, sleep } from '../core/utils';
import { fetchPage, fetchPost } from '../net/http';
import {
  dispatchXkResponse,
  isQueueConfirmPage,
  selectedRowSeqFromPage,
  volunteerChangeResult,
  type XkRequestKind,
  type XkResult,
} from '../domain/xk-response';
import { isXkDeadHtml } from './search';
import { fetchSelectedCourses, fetchCandidateCourses } from './records';

export type { XkResult };

/** 写请求种类（决定成功串与「整页能否兜底判拒绝」） */
function requestKindOf(m: string | undefined): XkRequestKind {
  if (m === 'changeZY') return 'changeZY';
  if (m === 'dlDelete' || m === 'deleteYxk') return 'drop';
  if (m === 'saveBksKcDl') return 'queue';
  return 'submit';
}

export interface FormSubmitOptions {
  /** GET 页在手、POST 之前：从页面派生/校正表单字段（如 changeZY 的课序原始拼写）。
   *  返回值 merge 进 postFields；token 由本函数最后落，派生字段覆盖不了它。 */
  deriveFields?: (html: string) => Record<string, string>;
}

/** 4xx 明确没到业务层（会话/参数），5xx 与网络中断则表单可能已落库 */
function postOutcomeUncertain(msg: string): boolean {
  const m = msg.match(/HTTP\s+(\d{3})/);
  return !m || Number(m[1]) >= 500;
}

/** 通用：GET 搜索页拿 token → POST 表单 → 响应分派（成功/拒绝/未知）→ 必要时排队二段 */
export async function fetchFormSubmit(
  ctx: Ctx,
  searchUrl: string,
  postFields: Record<string, string>,
  opts: FormSubmitOptions = {},
): Promise<XkResult> {
  const BASE = ctx.BASE;
  const kind = requestKindOf(postFields.m);
  const volunteerChange = kind === 'changeZY';
  let postStarted = false;
  try {
    const html = await fetchPage(searchUrl);
    const tokenMatch = html.match(/name="token"\s+value="([^"]+)"/);
    if (!tokenMatch) return { ok: false, msg: '无法获取 token' };
    if (opts.deriveFields) Object.assign(postFields, opts.deriveFields(html));
    postFields.token = tokenMatch[1]!;
    postStarted = true;
    const respText = await fetchPost(BASE + '/xkBks.vxkBksXkbBs.do', new URLSearchParams(postFields));
    // changeZY 用宽口径死页判定（会话超时页/WebVPN 壳页都不带结果通知）；
    // 其余请求维持原状，只认 accessDenied
    if (volunteerChange ? isXkDeadHtml(respText) : respText.includes('accessDenied')) {
      return { ok: false, msg: '操作被拒绝（会话失效）' };
    }

    const res = dispatchXkResponse(respText, kind);
    // 顺序与旧实现一致：明确成功 → 明确拒绝 → 排队二次确认 → 未知
    if (!volunteerChange && res.unknown && isQueueConfirmPage(respText)) {
      await sleep(1500);
      // 关键：第二次 POST 必须用响应页面里的新 token（第一次的 token 已被消耗）
      const newTokenMatch = respText.match(/name="token"\s+value="([^"]+)"/);
      if (!newTokenMatch) {
        return { ok: false, msg: '排队页未返回新 token，请稍后重试' };
      }
      const queueFields = { ...postFields, m: 'saveBksKcDl', token: newTokenMatch[1]! };
      const qText = await fetchPost(BASE + '/xkBks.vxkBksXkbBs.do', new URLSearchParams(queueFields));
      return dispatchXkResponse(qText, 'queue');
    }
    return res;
  } catch (e) {
    console.error(TAG, 'fetchFormSubmit ERROR:', e);
    const msg = e instanceof Error ? e.message : String(e);
    // changeZY 的 5xx/网络中断：表单可能已提交，不谎报失败——交给调用方轮询回读
    if (volunteerChange && postStarted && postOutcomeUncertain(msg)) {
      return { ok: false, submitted: false, unknown: true, msg: msg + '（未能确认，正在回读教务）' };
    }
    return { ok: false, msg };
  }
}

/** 轮询等待：总时长 >= 原固定 sleep，提前满足提前返回 */
export async function pollUntil(fn: () => Promise<boolean>, delay: number, tries: number): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    await sleep(delay);
    if (await fn()) return true;
  }
  return false;
}

export async function submitCourse(ctx: Ctx, code: string, seq: string, zy: number, flag: Flag): Promise<XkResult> {
  const { SEM, BASE } = ctx;
  // 确认比对一律走 keyOf：教务各页课序前导零不一致（'01'/'1'），裸串比较会把
  // 已生效的提交判成失败（历史教训：「不假成功」的对偶面——假失败）
  const target = keyOf(code, seq);
  zy = zy || 3;
  flag = flag || 'bx';
  const mSearch = { bx: 'bxSearch', xx: 'xxSearch', rx: 'rxSearch', ty: 'tySearch' }[flag] || 'bxSearch';
  const mVal = { bx: 'saveBxKc', xx: 'saveXxKc', rx: 'saveRxKc', ty: 'saveTyKc' }[flag] || 'saveBxKc';
  const extra = flag === 'rx' ? '&is_zyrxk=1' : '';
  const searchUrl = BASE + '/xkBks.vxkBksXkbBs.do?m=' + mSearch + '&p_xnxq=' + SEM + '&tokenPriFlag=' + flag + extra;
  const idName = { bx: 'p_bxk_id', xx: 'p_xxk_id', rx: 'p_rx_id', ty: 'p_rxTy_id' }[flag]!;
  const zyName = { bx: 'p_bxk_xkzy', xx: 'p_xxk_xkzy', rx: 'p_rx_xkzy', ty: 'p_rxTy_xkzy' }[flag]!;
  const fields: Record<string, string> = { m: mVal, p_xnxq: SEM, tokenPriFlag: flag, page: '' };
  fields[idName] = SEM + ';' + code + ';' + seq + ';';
  fields[zyName] = String(zy);
  if (flag === 'rx') {
    fields.is_zyrxk = '1';
    fields.p_rxklxm = '';
  }
  if (flag === 'ty') fields.rxTyType = '';
  const res = await fetchFormSubmit(ctx, searchUrl, fields);
  if (!res.submitted) {
    if (!res.unknown) return res;
    const hitSelUnknown = async () => {
      const sel = await fetchSelectedCourses(ctx);
      return sel.some(s => keyOf(s.code, s.seq) === target);
    };
    if (await pollUntil(hitSelUnknown, 700, 3)) return { ok: true, msg: '选课成功' };
    const candUnknown = (await fetchCandidateCourses(ctx)).rows;
    if (candUnknown.some(s => keyOf(s.code, s.seq) === target)) return { ok: true, msg: '已加入候补队列' };
    return { ok: false, msg: res.msg };
  }
  const hitSel = async () => {
    const sel = await fetchSelectedCourses(ctx);
    return sel.some(s => keyOf(s.code, s.seq) === target);
  };
  if (await pollUntil(hitSel, 700, 3)) return { ok: true, msg: '选课成功' };
  const cand = (await fetchCandidateCourses(ctx)).rows;
  const foundQueue = cand.some(s => keyOf(s.code, s.seq) === target);
  return foundQueue ? { ok: true, msg: '已加入候补队列' } : { ok: false, msg: '选课未生效，请确认课程类型是否正确' };
}

export async function dropCourse(ctx: Ctx, code: string, seq: string, isQueue: boolean): Promise<XkResult> {
  const { SEM, BASE } = ctx;
  const target = keyOf(code, seq);
  if (isQueue) {
    const searchUrl = BASE + '/xkBks.vxkBksXkbBs.do?m=dlSearchTab&p_xnxq=' + SEM;
    const res = await fetchFormSubmit(ctx, searchUrl, { m: 'dlDelete', p_xnxq: SEM, page: '', 'p_del_id': SEM + ';' + code + ';' + seq + ';' });
    if (!res.submitted) return res;
    const gone = async () => {
      const cand = (await fetchCandidateCourses(ctx)).rows;
      return !cand.some(s => keyOf(s.code, s.seq) === target);
    };
    if (await pollUntil(gone, 500, 3)) return { ok: true, msg: '已退出候补队列' };
    return { ok: false, msg: '退出队列未生效，请稍后重试' };
  }
  const searchUrl = BASE + '/xkBks.vxkBksXkbBs.do?m=yxSearchTab&p_xnxq=' + SEM + '&tokenPriFlag=yx';
  const res = await fetchFormSubmit(ctx, searchUrl, {
    m: 'deleteYxk',
    p_xnxq: SEM,
    page: '',
    tokenPriFlag: 'yx',
    tk: '',
    jhzy_kch: '',
    jhzy_kxh: '',
    jhzy_zy: '',
    'p_del_id': SEM + ';' + code + ';' + seq + ';',
  });
  if (!res.submitted) return res;
  const gone = async () => {
    const sel = await fetchSelectedCourses(ctx);
    return !sel.some(s => keyOf(s.code, s.seq) === target);
  };
  if (await pollUntil(gone, 500, 3)) return { ok: true, msg: '退选成功' };
  return { ok: false, msg: '退选未生效，请稍后重试' };
}

/** 志愿调整（已选课 ▲/▼）：提交后轮询已选表的权威志愿格，读到目标档位才算成功。
 *  changeZY 的响应页常驻学分上限等模板文本，故判定只认 showMsg 通知（见 domain/xk-response）；
 *  通知缺失/5xx/网络中断一律按 unknown 走轮询，不谎报失败。 */
export async function changeVolunteer(ctx: Ctx, code: string, seq: string, targetZy: number): Promise<XkResult> {
  const { SEM, BASE } = ctx;
  const searchUrl = BASE + '/xkBks.vxkBksXkbBs.do?m=yxSearchTab&p_xnxq=' + SEM + '&tokenPriFlag=yx';
  const res = await fetchFormSubmit(
    ctx,
    searchUrl,
    { m: 'changeZY', p_xnxq: SEM, tokenPriFlag: 'yx', page: '', tk: '', jhzy_kch: code, jhzy_kxh: seq, jhzy_zy: String(targetZy) },
    {
      // 课序原始拼写以已选表为准（'01' vs '1' 各页不一致）：changeZY 按课号+课序定位，
      // 卡片可能来自搜索行（另一种拼写）；同课号且归一后同课序才校正，避免改错课班
      deriveFields: (html): Record<string, string> => {
        const exact = selectedRowSeqFromPage(html, SEM, code);
        if (!exact || normSeq(exact) !== normSeq(seq) || exact === seq) return {};
        console.info(TAG, '[vol] changeZY 课序按已选表校正:', seq, '→', exact);
        return { jhzy_kxh: exact };
      },
    },
  );
  if (!res.ok) {
    // 诊断：只打通知原文（截断 120），不打整页 HTML——真机据此核对文案形态
    console.warn(TAG, '[vol] changeZY 响应:', (res.notice || res.msg || '(无通知)').slice(0, 120), '· unknown=' + !!res.unknown);
  }
  if (!res.submitted && !res.unknown) return { ok: false, msg: res.msg || '志愿调整提交失败' };

  let observed = 0;
  let sawPri = false;
  const confirmed = await pollUntil(async () => {
    const rows = await fetchSelectedCourses(ctx, { authoritativeOnly: true });
    const row = rows.find(c => keyOf(c.code, c.seq) === keyOf(code, seq));
    if (!row) return false;
    if (row.zyPri) {
      sawPri = true;
      return false;
    }
    const zy = Number(row.zy) || 0;
    if (zy > 0) observed = zy;
    return observed === targetZy;
  }, 500, 3);

  const out = volunteerChangeResult({ observed, targetZy, sawPri });
  if (out.ok) console.info(TAG, '[vol] changeZY 已确认：第' + observed + '志愿 · 响应通知:', (res.notice || '(无)').slice(0, 120));
  else if (res.ok) console.warn(TAG, '[vol] changeZY 未确认：' + out.msg + ' · 响应通知:', (res.notice || '(无)').slice(0, 120));
  return out;
}
