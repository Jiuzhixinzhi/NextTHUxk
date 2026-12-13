// ═══════════════════════════════════════════════════════════════
// NextTHUxk — 写响应分派 / 志愿调整判定测试
// 核心回归：changeZY 成功页正文自带「您的选课学分上限为…」模板，整页跑拒绝
// 字典会把成功判成失败（用户实锤「点▲从未成功」的根因）——成功/拒绝只看 showMsg。
// ═══════════════════════════════════════════════════════════════
import { describe, expect, it } from 'vitest';
import {
  dispatchXkResponse,
  isQueueConfirmPage,
  noticesOf,
  selectedRowSeqFromPage,
  volunteerChangeResult,
} from '../src/lib/domain/xk-response';

/** 教务页夹具：正文 + 内联脚本（showMsg/alert 都写在脚本里） */
const page = (body: string, script = ''): string =>
  `<!DOCTYPE html><html><head><meta charset="gbk"></head><body>${body}<script type="text/javascript">${script}</script></body></html>`;

/** changeZY 成功页的常驻模板文本（不能成为判据） */
const CREDIT_TEMPLATE = '<div>您的选课学分上限为 25 学分，已选课程学分 20 学分。</div><div>调用因冲突失败时可联系教务。</div>';

describe('dispatchXkResponse · changeZY', () => {
  it('成功页含「学分上限」模板 + showMsg("修改志愿成功") → 成功（根因回归）', () => {
    const res = dispatchXkResponse(page(CREDIT_TEMPLATE, 'showMsg("修改志愿成功");'), 'changeZY');
    expect(res).toMatchObject({ ok: true, submitted: true });
    expect(res.msg).toContain('修改志愿成功');
    expect(res.notice).toContain('修改志愿成功');
  });

  it('showMsg(\'操作成功\') → 成功（单引号 + 泛化成功语）', () => {
    const res = dispatchXkResponse(page('', "showMsg('操作成功');"), 'changeZY');
    expect(res).toMatchObject({ ok: true, submitted: true });
  });

  it('「您的选课学分上限为…」也是 showMsg 时，后到的结果通知优先（模板不抢占）', () => {
    const html = page('', 'showMsg("您的选课学分上限为25学分");showMsg("调整志愿成功");');
    expect(noticesOf(html)).toHaveLength(2);
    expect(dispatchXkResponse(html, 'changeZY')).toMatchObject({ ok: true, submitted: true });
  });

  it('showMsg("调整志愿失败：…") → 拒绝（只对通知文本判，不认整页成功串）', () => {
    const res = dispatchXkResponse(page(CREDIT_TEMPLATE, 'showMsg("调整志愿失败：该志愿名额已满");'), 'changeZY');
    expect(res.ok).toBe(false);
    expect(res.submitted).toBe(false);
    expect(res.unknown).toBeFalsy();
    expect(res.msg).toContain('名额已满');
  });

  it('「未能调整志愿成功」含子串「调整志愿成功」也判拒绝（失败词优先于成功正则）', () => {
    const res = dispatchXkResponse(page('', 'showMsg("未能调整志愿成功，请稍后再试");'), 'changeZY');
    expect(res.ok).toBe(false);
    expect(res.unknown).toBeFalsy();
  });

  it('无通知（整页只有模板文本）→ unknown，不得按整页判拒绝', () => {
    const res = dispatchXkResponse(page(CREDIT_TEMPLATE), 'changeZY');
    expect(res).toMatchObject({ ok: false, submitted: false, unknown: true });
    expect(res.msg).toContain('未返回明确');
  });

  it('通知文案无法归类 → unknown 且带回原文（截断 120 字）', () => {
    const res = dispatchXkResponse(page('', 'showMsg("已收到您的申请，请稍候");'), 'changeZY');
    expect(res.unknown).toBe(true);
    expect(res.msg).toBe('已收到您的申请，请稍候');
  });

  it('只有 alert 时也认（旧页面兜底）：alert("调整志愿成功") → 成功', () => {
    const res = dispatchXkResponse(page(CREDIT_TEMPLATE, "alert('调整志愿成功');"), 'changeZY');
    expect(res).toMatchObject({ ok: true, submitted: true });
  });

  it('通知超 120 字时 msg 截断，notice 保留原文', () => {
    const long = '调整志愿失败：' + '额'.repeat(300);
    const res = dispatchXkResponse(page('', `showMsg("${long}");`), 'changeZY');
    expect(res.msg.length).toBe(120);
    expect(res.notice!.length).toBeGreaterThan(120);
  });
});

describe('dispatchXkResponse · 普通选课/退选/排队（原口径保持）', () => {
  it('选课成功页 → ok/submitted', () => {
    expect(dispatchXkResponse(page('<div>选课成功</div>', ''), 'submit')).toMatchObject({
      ok: true,
      submitted: true,
      msg: '选课成功',
    });
  });

  it('加入队列成功页 → ok/submitted', () => {
    expect(dispatchXkResponse(page('<div>加入队列成功</div>', ''), 'submit')).toMatchObject({
      ok: true,
      submitted: true,
      msg: '已加入候补队列',
    });
  });

  it('普通拒绝页（无通知）→ 回退整页字典判拒绝并带原因', () => {
    const res = dispatchXkResponse(page('<div>选课失败：上课时间冲突</div>', ''), 'submit');
    expect(res.ok).toBe(false);
    expect(res.msg).toContain('冲突');
  });

  it('通知明确失败时页面残留的「选课成功」模板不算成功', () => {
    const res = dispatchXkResponse(page('<div>选课成功</div>', 'showMsg("选课失败：余量不足");'), 'submit');
    expect(res.ok).toBe(false);
    expect(res.msg).toContain('余量不足');
  });

  it('通知是无关模板时不阻断页面成功串（既有兜底不变）', () => {
    const res = dispatchXkResponse(page('<div>选课成功</div>', 'showMsg("您的选课学分上限为25学分");'), 'submit');
    expect(res).toMatchObject({ ok: true, submitted: true });
  });

  it('无法识别 → unknown 并带通知原文', () => {
    const res = dispatchXkResponse(page('', 'showMsg("系统维护中");'), 'submit');
    expect(res).toMatchObject({ ok: false, unknown: true, msg: '系统维护中' });
  });

  it('排队二段响应沿用「加入队列成功」口径', () => {
    expect(dispatchXkResponse(page('<div>加入队列成功</div>', ''), 'queue')).toMatchObject({ ok: true, submitted: true });
  });

  it('退选页无既有成功串 → unknown（交给轮询确认，维持原状）', () => {
    expect(dispatchXkResponse(page('<div>退选成功</div>', ''), 'drop')).toMatchObject({ ok: false, unknown: true });
  });
});

describe('isQueueConfirmPage', () => {
  it('同时含「是否排队」与 saveBksKcDl 才算二次确认页', () => {
    expect(isQueueConfirmPage('<div>是否排队</div><script>saveBksKcDl()</script>')).toBe(true);
    expect(isQueueConfirmPage('<div>是否排队</div>')).toBe(false);
    expect(isQueueConfirmPage('<div>选课成功</div>')).toBe(false);
  });
});

describe('volunteerChangeResult · 轮询结论', () => {
  it('读到目标档位 → 成功', () => {
    expect(volunteerChangeResult({ observed: 2, targetZy: 2, sawPri: false })).toMatchObject({ ok: true });
  });

  it('读到别的档位 → 明确失败并带 observed', () => {
    const res = volunteerChangeResult({ observed: 3, targetZy: 2, sawPri: false });
    expect(res.ok).toBe(false);
    expect(res.unknown).toBeFalsy();
    expect(res.msg).toContain('第3志愿');
  });

  it('读到优先志愿行 → 明确失败（暂不支持改回 1-3）', () => {
    const res = volunteerChangeResult({ observed: 0, targetZy: 2, sawPri: true });
    expect(res.ok).toBe(false);
    expect(res.unknown).toBeFalsy();
    expect(res.msg).toContain('优先志愿');
  });

  it('什么都没读到 → unknown（可能假失败，提示刷新核对）', () => {
    const res = volunteerChangeResult({ observed: 0, targetZy: 2, sawPri: false });
    expect(res).toMatchObject({ ok: false, unknown: true });
    expect(res.msg).toContain('刷新');
  });
});

describe('selectedRowSeqFromPage · 课序原始拼写', () => {
  const radio = (sem: string, code: string, seq: string): string =>
    `<input type="radio" name="p_del_id" value="${sem};${code};${seq};">`;

  it('取已选表删除 radio 里的课序拼写（保留前导零）', () => {
    const html = `<table><tr class="trr2"><td>${radio('2026-2027-1', '10720011', '01')}</td></tr></table>`;
    expect(selectedRowSeqFromPage(html, '2026-2027-1', '10720011')).toBe('01');
  });

  it('学期/课号不符 → 空（不借用别的课班拼写）', () => {
    const html = radio('2026-2027-1', '10720012', '02');
    expect(selectedRowSeqFromPage(html, '2026-2027-1', '10720011')).toBe('');
    expect(selectedRowSeqFromPage(html, '2025-2026-2', '10720012')).toBe('');
  });

  it('同课号出现两种课序拼写（歧义）→ 空，调用方沿用传入拼写', () => {
    const html = radio('2026-2027-1', '10720011', '01') + radio('2026-2027-1', '10720011', '1');
    expect(selectedRowSeqFromPage(html, '2026-2027-1', '10720011')).toBe('');
  });

  it('空参数/异常拼接不抛', () => {
    expect(selectedRowSeqFromPage('', '', '')).toBe('');
    expect(() => selectedRowSeqFromPage(radio('s', 'c', '1'), 's', 'c')).not.toThrow();
  });
});
