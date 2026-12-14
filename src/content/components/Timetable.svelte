<script lang="ts">
  import { draftStore, setPreview, removeActiveCourse, previewRowsNow } from '../../lib/stores/drafts.svelte.ts';

  const previewRows = $derived.by(() => previewRowsNow());
  import { session, removeManualEvent, dropCourseFlow, selectedPreviewRows } from '../../lib/stores/session.svelte.ts';
  import { retrySelBackfill } from '../../lib/stores/launch.svelte.ts';
  import { jumpTo } from '../../lib/stores/search.svelte.ts';
  import { layoutPreview, axisHours, dayNames, visibleDaysOf, hiddenDayBadge, weekendHiddenSummary, type PreviewBlock } from '../../lib/domain/timetable-layout';
  import { calcProb, priProb, probBg } from '../../lib/domain/probability';
  import { draftCourseFromSelected } from '../../lib/domain/draft';
  import { typeCodeToFlag } from '../../lib/domain/flags';
  import { hm, ORIGIN_COLORS } from '../../lib/domain/time';
  import { previewBlockMeta } from '../../lib/domain/preview';
  import { openWindow } from '../../lib/stores/modal.svelte.ts';
  import { showToast } from '../../lib/stores/toast.svelte.ts';
  import { view, setHideWeekend } from '../../lib/stores/view.svelte.ts';
  import { keyOf } from '../../lib/core/utils';
  import type { Course, ManualEvent } from '../../lib/domain/types';

  /** 可见天（保留原始 day 号+列头名）：隐藏周末只是不画那一列，
      周一至周五顺序不变、轴列也不动（轴范围由 layout 按可见天重算） */
  const visibleDays = $derived.by(() =>
    visibleDaysOf(view.hideSat, view.hideSun).map((day) => ({ day, name: dayNames[day - 1] ?? '' })),
  );

  const layout = $derived.by(() => {
    // 占用块与课程同池渲染（重叠自动分道）；previewRows 保持纯课程行（草稿/已选按 index 移除依赖）
    // 预览里已有来源课班时不再画它的影子占用：同位置双画会互相覆盖，且删除交互会撞车
    const previewKeys = new Set(previewRows.map((r) => keyOf(r.code, r.seq)));
    const rows: (Course | ManualEvent)[] = (previewRows as (Course | ManualEvent)[]).concat(
      session.manualEvents.filter((e) => !e.sourceKey || !previewKeys.has(e.sourceKey)),
    );
    return layoutPreview(rows, (c) => {
      const manual = (c as ManualEvent).manual === true;
      if (manual) return { color: '#8b5cf6', probLabel: '自定义', bg: 'rgba(139,92,246,.14)' };
      const cc = c as Course;
      const isSelectedView = draftStore.preview.kind === 'selected';
      const poolRow = session.allCourses.find((x) => keyOf(x.code, x.seq) === keyOf(cc.code, cc.seq));
      let prob: { color: string; label: string; bg: string } | null = null;
      // 「我符合优先」：按课班记忆的开关 → 课表块概率跟卡片走（已选/草稿两视图同口径；
      // 优先档取池行的 (N) 前缀，池行没有优先通道时维持 calcProb）。
      // 教务已声明优先志愿（池行 zyPri，卡片上不显示开关）同源：课表块也走优先通道。
      const priOn = !!session.priorityMine[keyOf(cc.code, cc.seq)] || !!poolRow?.zyPri;
      const pri = !session.isQueuePhase && priOn && poolRow ? priProb(poolRow) : null;
      if (pri) {
        prob = { color: pri.color, label: pri.percentLabel || pri.label, bg: probBg(pri.color) };
      }
      if (!prob && !session.isQueuePhase) {
        if (isSelectedView && cc.zy) {
          const p = calcProb(cc, typeCodeToFlag(cc.typeCode), cc.zy);
          if (p.prob >= 0) prob = { color: p.color, label: p.percentLabel || p.label, bg: probBg(p.color) };
        } else if (!isSelectedView && cc.flag && cc.zy) {
          if (poolRow) {
            const p = calcProb(poolRow, cc.flag, cc.zy);
            if (p.prob >= 0) prob = { color: p.color, label: p.percentLabel || p.label, bg: probBg(p.color) };
          }
        }
      }
      const cand = session.candidateCourses.find((x) => keyOf(x.code, x.seq) === keyOf(cc.code, cc.seq));
      const qd = session.queueDataMap[keyOf(cc.code, cc.seq)];
      const qdArg = qd ? { qRemaining: qd.qRemaining, qQueue: qd.qQueue, qCapacity: qd.qCapacity } : {};
      // 按行判定（非视图标志）：优先池行实时态，池行缺失时退回候选表/草稿快照
      const liveSelected = !!poolRow && !!poolRow.selected;
      const liveQueued = poolRow ? !poolRow.selected && !!poolRow.isCandidate : !!cand || cc.isCandidate || (cc as { queued?: boolean }).queued === true;
      const meta = previewBlockMeta(cc, session.isQueuePhase, liveSelected, !!liveQueued, qdArg as Record<string, { qRemaining: number; qQueue: number; qCapacity: number }>, cand, prob);
      return { color: meta.color, probLabel: meta.label, bg: meta.bg };
    }, { visibleDays: visibleDays.map((d) => d.day) });
  });

  /** 隐藏周末段控（两个独立小开关，B2）：`(N)` 计数与摘要下方提示行同源一份数据。
      计数 = 当天去重课程号数（「门」）；无课程但有自定义占用时 = 占用项数（「项」，
      占用不并入门）；两类都没有 → 0，控件上不显示数字。 */
  const weekend = $derived(weekendHiddenSummary(layout.blocks, view.hideSat, view.hideSun));
  const HIDE_DAYS = [
    { key: 'sat' as const, day: 6, label: '六' },
    { key: 'sun' as const, day: 7, label: '日' },
  ];
  function hiddenOf(key: 'sat' | 'sun'): boolean {
    return key === 'sat' ? view.hideSat : view.hideSun;
  }
  function dayCountOf(key: 'sat' | 'sun'): number {
    return hiddenDayBadge(weekend[key]);
  }

  /** 整点刻度：轴标签与每天背景网格线共用同一份，保证节奏与首末一致 */
  const axisTicks = $derived(axisHours(layout.A0, layout.A1));
  /** 标签只画能整块放进网格的那几条：A1 是 30 分对齐（如 22:00 / 20:00），
      末刻可能正好压在容器底边，硬画会出半截字。网格线仍用全量 ticks（超出被裁）。 */
  const AXIS_LABEL_H = 10; // .nx-tta-hl 9px 字（line-height:1）+ 1px 余量
  const axisLabels = $derived(axisTicks.filter((t) => t.labelTop + AXIS_LABEL_H <= layout.H));

  const previewLabel = $derived((() => {
    const p = draftStore.preview;
    if (p.kind === 'selected') return '当前已选';
    const d = draftStore.drafts.find((x) => x.id === p.id);
    return d ? '草稿「' + d.name + '」' + (d.id === draftStore.activeId ? ' · 活跃' : '') : '当前已选';
  })());

  function onBlockClick(b: PreviewBlock) {
    if (b.manual) return;
    if (b.code) jumpTo(b.code, b.seq || '0', b.teacher);
  }

  async function onBlockRemove(b: PreviewBlock) {
    if (b.manual) {
      await removeManualEvent(b.id!);
      return;
    }
    if (draftStore.preview.kind === 'selected') {
      const c = session.allCourses.find((x) => keyOf(x.code, x.seq) === keyOf(b.code || '', b.seq || '0'));
      await dropCourseFlow(b.code!, b.seq || '0', c?.name || b.label);
      return;
    }
    const idx = previewRows.findIndex((x) => keyOf(x.code, x.seq) === keyOf(b.code || '', b.seq || '0'));
    if (idx >= 0) removeActiveCourse(idx);
  }

  const summary = $derived((() => {
    const total = previewRows.reduce((s, c) => s + (c.credits || 0), 0);
    return previewRows.length + '门课 · ' + total + '学分' + (session.manualEvents.length ? ' · 自定义占用' + session.manualEvents.length + '项' : '');
  })());

  function goSimSelected() {
    const rows = selectedPreviewRows();
    if (!rows.length) {
      showToast(false, '当前已选为空');
      return;
    }
    openWindow({
      kind: 'creditSim',
      courses: rows.map(draftCourseFromSelected),
      title: '当前已选',
      certainKeys: session.isQueuePhase
        ? rows.filter((r) => r.selected && !r.isCandidate).map((r) => keyOf(r.code, r.seq))
        : undefined,
    });
  }

  function onRetry() {
    retrySelBackfill();
  }

  /** 未定块点击只做「定位」，不移除——移除一律走 hover 出现的 ✕，防误触 */
  function undetClick(u: { manual: boolean; code: string; seq: string; id?: number }) {
    if (u.manual || draftStore.preview.kind !== 'selected') return;
    const c =
      session.allCourses.find((x) => keyOf(x.code, x.seq) === keyOf(u.code, u.seq)) ||
      session.candidateCourses.find((x) => keyOf(x.code, x.seq) === keyOf(u.code, u.seq));
    jumpTo(u.code, u.seq, c?.teacher);
  }

  function removeUndet(u: { manual: boolean; code: string; seq: string; id?: number }) {
    if (u.manual) {
      void removeManualEvent(u.id!);
      return;
    }
    if (draftStore.preview.kind === 'selected') return;
    const idx = previewRows.findIndex((x) => keyOf(x.code, x.seq) === keyOf(u.code, u.seq));
    if (idx >= 0) removeActiveCourse(idx);
  }

  function originColorOf(b: PreviewBlock): string {
    return ORIGIN_COLORS[b.origin] || '#666';
  }

  /** 块内小字：`学分cr · 课序(教师)`（缺项省略；如 `4cr · 1(张三)`），manual 不显 */
  function blockSub(b: PreviewBlock): string {
    if (b.manual) return '';
    const cr = b.credits ? b.credits + 'cr' : '';
    const seq = b.seq && b.seq !== '0' ? String(parseInt(b.seq, 10) || 0) : '';
    const teacher = b.teacher ? (seq ? '(' + b.teacher + ')' : b.teacher) : '';
    return [cr, seq + teacher].filter(Boolean).join(' · ');
  }
</script>

<div class="nx-sec">
  <div class="nx-sec-title flex items-center nx-tta-head">
    <div class="flex items-center gap-2" style="flex:1;min-width:0;">
      <span style="white-space:nowrap;">课表预览</span>
      <span style="font-size:11px;color:var(--nx-ink-soft);font-weight:400;">{previewLabel}</span>
    </div>
    <div class="nx-tta-acts">
      <!-- 隐藏周末（B2）：两个独立开关，六/日各藏一列；aria-pressed + accent 实底表达开合 -->
      <span class="nx-tta-hide" role="group" aria-label="隐藏周末列">
        <span class="nx-tta-hide-label">隐藏</span>
        {#each HIDE_DAYS as h (h.key)}
          {@const on = hiddenOf(h.key)}
          {@const n = dayCountOf(h.key)}
          <button
            type="button"
            class="nx-tta-hide-btn"
            class:on={on}
            aria-pressed={on}
            title={(on ? '恢复' : '隐藏') + (dayNames[h.day - 1] ?? '') + '这一列'}
            onclick={() => setHideWeekend(h.key, !on)}
          >{h.label}{#if n}<span class="n">({n})</span>{/if}</button>
        {/each}
      </span>
      {#if draftStore.preview.kind === 'selected'}
        <button class="nx-stage-btn" title="对当前已选（含候补）做学分中签模拟" onclick={goSimSelected}>学分模拟</button>
      {/if}
      <button class="nx-stage-btn" onclick={() => openWindow({ kind: 'manualEvent' })}>＋ 添加占用</button>
    </div>
  </div>

  <div class="flex gap-1.5 flex-wrap" style="margin-bottom:8px;">
    <button class="nx-chip" class:on={draftStore.preview.kind === 'selected'} onclick={() => setPreview({ kind: 'selected' })}>当前已选</button>
    {#if draftStore.drafts.length}
      <button
        class="nx-chip"
        class:on={draftStore.preview.kind === 'draft' && draftStore.preview.id === draftStore.activeId}
        onclick={() => setPreview({ kind: 'draft', id: draftStore.activeId })}
      >活跃草稿</button
      >
      {#each draftStore.drafts.filter((d) => d.id !== draftStore.activeId) as active_ (active_.id)}
        <button
          class="nx-chip"
          class:on={draftStore.preview.kind === 'draft' && draftStore.preview.id === active_.id}
          onclick={() => setPreview({ kind: 'draft', id: active_.id })}
        >{active_.name}</button
        >
      {/each}
    {/if}
  </div>

  {#if !layout.blocks.length && !layout.undet.length && !session.manualEvents.length}
    <div class="nx-st">选课后自动生成预览；无固定时段的课程列在下方</div>
  {:else}
    <div class="nx-tta">
      <!-- 轴列外包一层「空表头 + 轴体」，与 .nx-tta-day 的 .nx-tta-day-h + .nx-tta-day-b 同构：
           空表头与「周一」同 class、同文字（visibility:hidden 仍占位），两列 body 原点因此重合。
           原先轴直接作为 flex 兄弟，缺一个表头高度，标签整体高出网格一条 -->
      <div class="nx-tta-axis-col">
        <div class="nx-tta-day-h" aria-hidden="true">{dayNames[0]}</div>
        <div class="nx-tta-axis" style="height:{layout.H}px;">
          {#each axisLabels as t (t.at)}
            <span class="nx-tta-hl" style="top:{t.labelTop}px;">{t.label}</span>
          {/each}
        </div>
      </div>
      {#each visibleDays as d (d.day)}
        <div class="nx-tta-day">
          <div class="nx-tta-day-h">{d.name}</div>
          <div class="nx-tta-day-b" style="height:{layout.H}px;">
            {#each axisTicks as t (t.at)}
              <span class="nx-tta-line" style="top:{t.top}px;"></span>
            {/each}
            {#each layout.blocks.filter((b) => b.day === d.day) as b (b.key + '_' + b.begin + '_' + b.end)}
              {@const isOverlay = b.manual && b.overlap === true}
              {@const bh = Math.max(isOverlay ? 18 : 14, Math.round((b.end - b.begin) * 0.72) - 2)}
              {@const sub = blockSub(b)}
              <div
                class:manual={b.manual}
                class:overlay={isOverlay}
                class="nx-tta-b"
                style="top:{Math.round((b.begin - layout.A0) * 0.72)}px;height:{bh}px;left:calc({b.lane * 100 / b.lanes}% + 1px);width:calc({100 / b.lanes}% - 2px);{b.manual ? '' : 'background:' + (b.bg || b.color + '22') + ';'}border-left:3px solid {b.color};"
                title={isOverlay ? undefined : b.title}
                onclick={() => onBlockClick(b)}
              >
                {#if isOverlay}
                  <div class="nx-tta-ovl" class:slim={bh < 26}>
                    <span class="nx-tta-ovl-name">{b.label}</span>
                    <span class="nx-tta-ovl-time">
                      <span class="nx-tta-ovl-t">{hm(b.begin)}-{hm(b.end)}</span>
                      <span
                        class="nx-tta-ovl-x"
                        title={b.title + ' · 删除此占用'}
                        onclick={(e) => {
                          e.stopPropagation();
                          void onBlockRemove(b);
                        }}
                      >✕</span
                      >
                    </span>
                  </div>
                {:else}
                  <div class="nx-tta-l" class:tight={bh < 38}>
                    {#if b.origin}
                      <span class="nx-tta-origin" style="background:{originColorOf(b)};">{b.origin}</span>
                    {/if}
                    <span class="nx-tta-name">{b.label}</span>
                    {#if sub}
                      <span class="nx-tta-sub">{sub}</span>
                    {/if}
                    {#if b.probLabel || b.week}
                      <span class="nx-tta-bot">
                        {#if b.probLabel}
                          <span class="nx-tt-prob" style="color:{b.color};">{b.probLabel}</span>
                        {/if}
                        {#if b.week}
                          <span class="nx-tta-week">{b.week}</span>
                        {/if}
                      </span>
                    {/if}
                  </div>
                  <span
                    class="nx-tta-x"
                    title="移除"
                    onclick={(e) => {
                      e.stopPropagation();
                      void onBlockRemove(b);
                    }}
                  >✕</span
                  >
                {/if}
              </div>
            {/each}
          </div>
        </div>
      {/each}
    </div>

    {#if layout.undet.length}
      <div style="margin-top:10px;font-size:11px;color:var(--nx-faint);">
        时间未定 / 无固定时段（{layout.undet.length} 门，不含在上方网格中）
        {#if draftStore.preview.kind === 'selected'}
          <button
            type="button"
            style="margin-left:8px;background:rgba(47,107,255,.12);border:none;color:var(--nx-accent);border-radius:4px;padding:1px 8px;cursor:pointer;font-size:10px;"
            onclick={onRetry}
          >重试解析</button
          >
        {/if}
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
        {#each layout.undet as u, ui (u.code + '_' + u.seq + (u.manual ? 'm' : '') + '_' + ui)}
          <span class="nx-tt-undet" onclick={() => undetClick(u)} title={u.manual || draftStore.preview.kind !== 'selected' ? '悬停 ✕ 移除' : '点击定位到搜索结果'}>
            {u.label} · {u.credits}学分
            {#if u.manual || draftStore.preview.kind !== 'selected'}
              <button
                type="button"
                class="nx-tt-undet-x"
                title={u.manual ? '移除占用' : '从草稿移除'}
                onclick={(e) => {
                  e.stopPropagation();
                  removeUndet(u);
                }}>✕</button
              >
            {:else}
              <i class="nx-tt-locate">定位</i>
            {/if}
          </span>
        {/each}
      </div>
    {/if}

    {#if session.manualEvents.length}
      <div class="nx-manual-list" style="margin-top:8px;">
        <span class="nx-manual-list-label">自定义占用</span>
        {#each session.manualEvents as e (e.id)}
          <button type="button" class="nx-manual-chip" title="删除此占用" onclick={() => void removeManualEvent(e.id)}>
            {e.name}{e.begin ? ' · 周' + '一二三四五六日'[Number(e.day) - 1] + ' ' + e.begin + '-' + e.end : ''}{e.week && e.week !== '全周' ? '(' + e.week + ')' : ''}　✕
          </button>
        {/each}
      </div>
    {/if}

    <div class="nx-st ok" style="margin-top:6px;">{summary}</div>
    {#if weekend.hint}
      <!-- 被隐藏那天确有内容时才有这一行：只列被隐藏的内容（前 3 项，超出「等 N 项」） -->
      <div class="nx-tta-hidden-hint">{weekend.hint}</div>
    {/if}
  {/if}
</div>

