<script lang="ts">
  import type { Course, Flag } from '../../lib/domain/types';
  import { allowedFlags, entryBaseFlag, flagName, typeCodeToFlag } from '../../lib/domain/flags';
  import { ORIGIN_COLORS } from '../../lib/domain/time';
  import { courseCardModel, type ChainNode } from '../../lib/domain/card-model';
  import { tongshiGroupOf } from '../../lib/domain/tongshi';
  import { deptCodeFromCode, deptNameOf } from '../../lib/api/dept';
  import { scoreBuckets, lowScoreCount, scoreLv } from '../../lib/domain/scores';
  import { session, doChangeVolunteer, doSubmitCourse, dropCourseFlow, setPriorityMine } from '../../lib/stores/session.svelte.ts';
  import { addCourseToActive } from '../../lib/stores/drafts.svelte.ts';
  import { probHist } from '../../lib/stores/probhist.svelte.ts';
  import { showToast, showXkResult } from '../../lib/stores/toast.svelte.ts';
  import { confirmDialog, openWindow } from '../../lib/stores/modal.svelte.ts';
  import { cardExpanded, toggleCard } from '../../lib/stores/uicards.svelte.ts';
  import type { PreviewSpan } from '../../lib/domain/conflict';
  import { keyOf } from '../../lib/core/utils';

  let { course, conflictSpans }: { course: Course; conflictSpans: PreviewSpan[] } = $props();

  let busy = $state(false);
  let selFlag = $state<string>(entryBaseFlag(course));
  let selZy = $state<number>(3);

  /** 「我符合优先」：按课班记忆的本地开关（只切概率展示口径，不参与提交）；
   *  键与池行同源（keyOf 归一 seq 前导零），池行/展示行共用同一个记忆 */
  const mine = $derived(!!session.priorityMine[keyOf(course.code, course.seq)]);

  // ─── 已选卡的池行权威态（展示行是搜索行，applyMarks 不写 zy/typeCode）：effect 里同步
  //     选择器初值必须读它，否则「加入草稿」把草稿快照记成 3 志愿/必修（法语会被记错），
  //     提交差量跟着错。声明在 effect 之前，避免 effect 读到后声明的 model 形成环。
  const liveState = $derived.by(() => {
    if (!course.selected) return course;
    const live = session.allCourses.find((x) => keyOf(x.code, x.seq) === keyOf(course.code, course.seq));
    return live || course;
  });

  $effect(() => {
    // 等值守卫：仅在真正变化时写，消除「写→失效→重跑」振荡面
    const nf = course.selected ? typeCodeToFlag(liveState.typeCode || course.typeCode) : selFlag;
    // 未知志愿号仍兜底 3（草稿条目必须 1-3；展示高亮走 model.curZy=0，不兜底）；
    // 优先志愿行无志愿号（zy 恒 0）→ 0，禁止被兜底成 3 志愿（AGENTS 常见回归 1）
    const nz = course.selected ? (liveState.zyPri ? 0 : Number(liveState.zy) || 3) : selZy || 3;
    if (nf !== selFlag) selFlag = nf;
    if (nz !== selZy) selZy = nz;
  });

  // ─── 视图模型：容量条/开课线/中签链/涨跌/折叠行数字/冲突摘要口径全在 domain/card-model ───
  const model = $derived.by(() =>
    courseCardModel({
      course,
      isQueuePhase: session.isQueuePhase,
      selFlag: selFlag as Flag,
      selZy,
      queueDataMap: session.queueDataMap,
      candidateCourses: session.candidateCourses,
      allCourses: session.allCourses,
      hist: probHist.map[keyOf(course.code, course.seq)],
      conflictSpans,
      priorityMine: mine,
    }),
  );
  const meta = $derived(model.meta);
  const priStat = $derived(model.priStat);
  const capText = $derived(model.capText);
  const openRisk = $derived(model.openRisk);
  const chain = $derived(model.chain);
  /** 链里至少一格有概率：全部无数据时整块不渲染（否则展开每张缺数据的卡都冒 9 个灰格） */
  const chainHasProb = $derived(chain.some((n) => !n.muted));
  const cardDelta = $derived(model.delta);
  const miniNum = $derived(model.miniNum);
  const conflicts = $derived(model.conflicts);
  const conflictMini = $derived(model.conflictMini);
  const subText = $derived(model.subText);
  const origins = $derived(model.origins);
  /** 通识课组标签（决策稿 2026-12-14 方案 A）：只有能认出四大课组的课才显示，非通识不占位 */
  const tsGroup = $derived(tongshiGroupOf(course.tongshiGroup));
  const selZyDisp = $derived(model.selZyDisp);
  /** 教务已声明优先志愿（池行权威）：概率走优先通道、隐藏「我符合优先」开关 */
  const zyPri = $derived(model.zyPri);
  const priActive = $derived(model.priActive);

  const scoreRef = $derived(course._scoreRef);

  // ─── 校评 7 档分布（悬停/聚焦浮层）：纯本地缓存数据，不发请求；
  //     旧缓存无 f（分档）→ scoreDist = null，徽章保留原生 title 降级 ───
  let scoreTip = $state(false);
  const scoreDist = $derived.by(() => {
    const f = scoreRef?.f;
    if (!f || !f.length) return null;
    const buckets = scoreBuckets(f); // index0 = 1 分
    const bars = buckets.reduce((m, n) => (n > m ? n : m), 0) || 1; // 条长基准 = 最高档人数
    const total = scoreRef?.count || buckets.reduce((s, n) => s + n, 0);
    const low = lowScoreCount(f); // ≤3 分（1+2+3 档）
    const rows = buckets
      .map((n, i) => ({ score: i + 1, n, pct: Math.round((n / bars) * 100), low: i < 3 })) // 1–3 分整行标红
      .reverse(); // 7 分在上、1 分在下
    const lowPct = total > 0 ? Math.round((low / total) * 1000) / 10 : 0;
    return { rows, total, low, lowPct };
  });

  // ─── 课号拆段：首位·院系码(蓝)·尾段（尾段末位承载学分：放大加粗） ───
  const codeParts = $derived.by(() => {
    const code = String(course.code || '');
    const dseg = deptCodeFromCode(code);
    const last = code.slice(-1);
    const creditLast = /^\d$/.test(code.slice(-1)) && (!course.credits || Number(course.credits) === Number(last));
    return { head: dseg ? code.slice(0, 1) : '', dept: dseg, body: (dseg ? code.slice(4) : code).slice(0, -1), last, creditLast };
  });

  /** 课号 chip 悬浮：附带开课院系名（课时内蓝段只表码，名反查进 tooltip） */
  const codeTitle = $derived.by(() => {
    const name = deptNameOf(String(course.code || ''));
    return name ? `${course.code} · ${name}` : course.code;
  });

  // ─── 渐进式披露：手动覆盖优先，自动规则兜底
  // （优先级：已选/候补 > 冲突一律折叠（红标明示课节+课名，压过开课线风险与 available）> 开课线风险/可用展开；
  //   available 两阶段统一：课余量按 qRemaining>0 回写，预选为搜索页未满标志） ───
  const cardKey = $derived(keyOf(course.code, course.seq));
  const autoOpen = $derived.by(() => {
    if (course.selected || course.isCandidate) return true;
    if (conflicts.length > 0) return false;
    if (openRisk != null) return true;
    return !!course.available;
  });
  const exp = $derived(cardExpanded(cardKey, autoOpen));

  // 卡片收起时关掉校评浮层：否则「全部收起 / 再展开」后浮层会无悬停地自己出现
  $effect(() => {
    if (!exp) scoreTip = false;
  });

  /** 切换展开（志愿格常显，无需收起时复位任何链行状态） */
  function toggleExp(): void {
    toggleCard(cardKey, autoOpen);
  }

  /** 整卡点击切换展开；按钮/下拉/链接等交互元素不触发。
   *  校评徽章/浮层也排除：悬停看分布时误点不应把卡片收起、连浮层一起关掉。 */
  function onCardClick(ev: MouseEvent): void {
    if ((ev.target as HTMLElement).closest('button, select, a, input, option, .nx-score-wrap')) return;
    toggleExp();
  }

  function onAddDraft() {
    // 入稿取池行权威的志愿/类型（展示行是搜索行，只带 selected 标记）：否则优先志愿行
    // 会被记成 3 志愿、类型回落成必修；其余展示字段仍用展示行（教师/时间/说明更全）
    const src: Course = course.selected
      ? { ...course, zy: liveState.zy ?? 0, zyPri: liveState.zyPri, typeCode: liveState.typeCode || course.typeCode, typeLabel: liveState.typeLabel || course.typeLabel }
      : course;
    const res = addCourseToActive(src, selFlag as Flag, selZy);
    showToast(res.ok, res.msg);
  }

  async function onDrop() {
    busy = true;
    try {
      await dropCourseFlow(course.code, course.seq, course.name);
    } finally {
      busy = false;
    }
  }

  /** 直接正选：课满时走 submitCourse 内部二段 saveBksKcDl 自动入候补队列 */
  async function onSelect() {
    const queue = session.isQueuePhase && !course.available;
    if (
      !(await confirmDialog(
        `${queue ? '排队选' : '选'}「${course.name}」？`,
        `${course.seq ? course.seq + '课序 · ' : ''}${flagName(selFlag as Flag)} · 第${selZy}志愿 · 教务确认后生效。${queue ? '当前课班余量为 0，将进入候补队列。' : ''}`
      ))
    )
      return;
    busy = true;
    try {
      const res = await doSubmitCourse(course.code, course.seq, selZy, selFlag);
      showXkResult(res);
    } finally {
      busy = false;
    }
  }

  async function onVolChange(dir: 'up' | 'down') {
    // 优先档没有可提交的数值目标（教务是否允许优先行改回 1-3 未知 → 不猜，按钮已禁用）
    if (zyPri) return;
    // 基准必须是解析后的 curZy（展示行是搜索行，zy 恒空）：否则从池行取到志愿号后
    // ▲▼ 已按 curZy 放开，这里仍读 course.zy||1，点击会降成空操作/错档。
    const zy = model.curZy;
    if (!(zy > 0)) return;
    const target = dir === 'up' ? zy - 1 : zy + 1;
    if (target < 1 || target > 3) return;
    const res = await doChangeVolunteer(course.code, course.seq, target);
    showToast(res.ok, res.msg);
  }
</script>

<div class:selected={course.selected} class="nx-card" class:mini={!exp} onclick={onCardClick}>
  {#snippet chainNode(node: ChainNode)}

    <button
      type="button"
      class="nx-chain-node {node.active ? 'active' : ''} {node.pri ? 'pri' : ''} {node.pri && priActive ? 'mine' : ''} {node.muted ? 'muted' : ''}"
      title="{node.title}"
      onclick={() => {
        openWindow({ kind: 'probTrend', code: course.code, seq: course.seq, flag: node.flag, zy: node.zy });
      }}
    ><span class="nx-chain-p" style={node.muted ? '' : 'background:' + (node.pri ? '#8b5cf6' : node.color) + ';color:#fff;'}>{node.muted ? '—' : node.pct}</span><span class="nx-chain-r">{node.ratio && node.ratio !== '无数据' ? node.ratio : '—'}</span></button
    >
  {/snippet}

  {#snippet probBtn()}
    {#if !session.isQueuePhase}
      <button
        type="button"
        class="nx-prob-btn"
        style="color:{meta.color};background:{meta.bg};"
        title="查看当前志愿的趋势"
        onclick={() => {
          openWindow({ kind: 'probTrend', code: course.code, seq: course.seq, flag: model.curFlag, zy: model.curZy });
        }}
      >{meta.prob >= 0 ? meta.percentLabel : meta.label}</button>
      {#if cardDelta !== null}
        <span class="nx-trend-delta {cardDelta > 0 ? 'up' : cardDelta < 0 ? 'down' : ''}" title="相对上一志愿检查点窗口">
          {cardDelta > 0 ? '▲ +' + cardDelta + '%' : cardDelta < 0 ? '▼ ' + cardDelta + '%' : '– 0%'}
        </span>
      {/if}
    {/if}
  {/snippet}

  {#snippet selTag()}
    {#if course.selected}
      <span class="nx-tag nx-tag-sel">已选</span>
    {:else if !course.available}
      <span class="nx-tag nx-tag-no">已满</span>
    {/if}
  {/snippet}
  {#if exp}
    <div class="flex items-center gap-2">
      <span class="nx-card-name">{course.name}</span>
      {#if course.code}
        <span class="nx-code" title="{codeTitle}">
          {#if codeParts.dept}
            <span class="nx-code-head">{codeParts.head}</span><span class="nx-code-dept">{codeParts.dept}</span>{codeParts.body}
          {:else}
            {codeParts.body}
          {/if}
          {#if codeParts.creditLast}
            <span class="nx-code-last" title={Number(course.credits) > 0 ? '课号末位即学分：' + course.credits + ' 学分' : undefined}>{codeParts.last}</span>
          {:else}
            {codeParts.last}
            {#if Number(course.credits) > 0}
              <span class="nx-code-sep"></span><span class="nx-code-credit" title="{course.credits}学分">{course.credits}学分</span>
            {/if}
          {/if}
        </span>
      {/if}
      <span class="nx-head-right">
        {#if scoreRef}
          <span
            class="nx-score-wrap"
            role="presentation"
            onmouseenter={() => {
              scoreTip = true;
            }}
            onmouseleave={() => {
              scoreTip = false;
            }}
          >
            <span
              class="nx-score-badge {scoreLv(scoreRef.avg)}"
              role="button"
              tabindex="0"
              aria-expanded={scoreTip && !!scoreDist}
              aria-label="校评 {scoreRef.avg.toFixed(1)} 分（7 分制），{scoreRef.count} 人参评{scoreDist
                ? '，悬停或聚焦查看 7 档分布'
                : ''}"
              title={scoreDist
                ? undefined
                : `教务系统评教均分（7 分制，按授课教师匹配）· ${scoreRef.count}人参评 · 数据截至上一学期`}
              onfocus={() => {
                scoreTip = true;
              }}
              onblur={() => {
                scoreTip = false;
              }}
              onkeydown={(e) => {
                if (e.key === 'Escape') scoreTip = false;
              }}
            >校评 {scoreRef.avg.toFixed(1)}<i>{scoreRef.count}人</i></span
            >
            {#if scoreTip && scoreDist}
              <div class="nx-score-pop" role="dialog" aria-label="校评分布">
                <div class="nx-score-pop-head">
                  <span class="nx-score-pop-title">校评分布</span>
                  <span class="nx-score-pop-mode">7 分制</span>
                </div>
                <div class="nx-score-pop-sub">{course.name} · {course.teacher || '—'} · {scoreDist.total} 人参评</div>
                <div class="nx-score-rows">
                  {#each scoreDist.rows as r (r.score)}
                    <div class="nx-score-row" class:low={r.low}>
                      <span class="nx-score-lab">{r.score}</span>
                      <span class="nx-score-bar"><i style="width:{r.pct}%"></i></span>
                      <span class="nx-score-cnt"><b>{r.n}</b> 人</span>
                    </div>
                  {/each}
                </div>
                <div class="nx-score-foot">
                  <span class="nx-score-low">{scoreDist.low}</span>
                  <span class="nx-score-lowlabel">人打了低分（≤3 分 · {scoreDist.lowPct}%）</span>
                  <span class="nx-score-src">教务评教</span>
                </div>
              </div>
            {/if}
          </span>
        {/if}
        {#if course._tbRef && course._tbRef.count}
          <button
            type="button"
            class="nx-tb-badge {course._tbRef.avg >= 4.5 ? 'lv-hi' : course._tbRef.avg >= 4 ? 'lv-good' : course._tbRef.avg >= 3 ? 'lv-mid' : 'lv-bad'}"
            title="THU选课社区评分 · 点击查看全部点评"
            onclick={() => {
              openWindow({ kind: 'reviews', code: course.code, seq: course.seq });
            }}
          >★{Number(course._tbRef.avg).toFixed(1)}<i>{course._tbRef.count}评</i></button
          >
        {/if}
        <button type="button" class="nx-chev" title="收起" onclick={() => toggleExp()}>▾</button>
      </span>
    </div>

    <div class="flex flex-wrap gap-1 items-center">
      {#if origins}
        <span class="nx-tag" style="color:#fff;background:{ORIGIN_COLORS[origins] || '#666'};border:none;">{origins}</span>
      {/if}
      {@render selTag()}
      {#if tsGroup}
        <span class="nx-tag nx-tag-ts" title="{tsGroup.full}">通识 · <b>{tsGroup.short}</b></span>
      {/if}
      {#if subText}
        <span class="nx-tagline-soft" title="{course.time}">{subText}</span>
      {/if}
    </div>

    {#if capText}
      <div class="nx-cap-wrap">
        <div class="nx-cap" title="{(capText.title)}{openRisk ? ' · 未达开课线(仅' + openRisk.used + '人' + openRisk.label + ')' : ''}">
          <div class="nx-cap-fill" style="width:{capText.pct}%;background:{capText.color};"></div>
          <span class="nx-cap-txt">{capText.text}</span>
        </div>
        {#if openRisk}
          <span class="nx-cap-risk">未达开课线</span>
        {/if}
      </div>
    {/if}

    {#if conflicts.length > 0}
      <div class="nx-conflict">
        <span class="nx-conflict-label">时间冲突</span>
        {#each conflicts.slice(0, 3) as cf}
          <span class="nx-conflict-chip">{cf.day}{cf.slot} {cf.name}</span>
        {/each}
        {#if conflicts.length > 3}
          <span class="nx-conflict-more">+{conflicts.length - 3}</span>
        {/if}
      </div>
    {/if}

    {#if course.xkTextNote}
      <div style="font-size:11px;color:var(--nx-amber);padding:3px 8px;background:rgba(255,159,26,.06);border-radius:4px;line-height:1.4;">
        {course.xkTextNote}
      </div>
    {/if}

    {#if !session.isQueuePhase && chain.length && chainHasProb}
      {@const myZy = model.curZy}
      <div class="nx-chain-head">
        <span class="nx-chain-mine"
          >{meta.flagLabel}{#if zyPri} · 优先志愿{:else if myZy} · 我的 {myZy} 志愿{:else if course.selected} · 已选{/if}{#if priActive && !zyPri} · 优先{/if}</span
        >
        <span class="nx-chain-pct" style="color:{priActive ? '#6d28d9' : meta.color}">{meta.percentLabel || meta.label}</span>
        <span class="nx-chain-legend">上=中签率 · 下=报名/可争位</span>
        {#if priStat && !zyPri}
          <button
            type="button"
            class="nx-pri-sw"
            class:on={mine}
            title={mine ? '勾选：按优先通道算我的概率（点击取消）' : '勾选：按优先通道算我的概率'}
            onclick={() => {
              void setPriorityMine(keyOf(course.code, course.seq), !mine);
            }}><span class="bx"></span>我符合优先</button
          >
        {/if}
      </div>
      <div class="nx-chain">
        {#each chain as node (node.key)}
          {@render chainNode(node)}
        {/each}
      </div>
    {/if}

    <div class="flex items-center gap-1.5 flex-wrap">
      <button
        type="button"
        class="nx-ghost-btn"
        style="font-size:11px;padding:3px 10px;"
        onclick={() => {
          openWindow({ kind: 'course', code: course.code, teacherId: course.teacherId || '' });
        }}
      >简介</button
      >
      {#if course.selected}
        {#if zyPri}
          <span style="font-size:11px;color:var(--nx-ink-soft);">优先志愿{course.typeLabel ? ' · ' + course.typeLabel : ''}</span>
        {:else if selZyDisp > 0}
          <span style="font-size:11px;color:var(--nx-ink-soft);">第{selZyDisp}志愿{course.typeLabel ? ' · ' + course.typeLabel : ''}</span>
        {:else if course.typeLabel}
          <span style="font-size:11px;color:var(--nx-ink-soft);">{course.typeLabel}</span>
        {/if}
        {@render probBtn()}
        <button
          type="button"
          class="nx-vol-btn"
          disabled={!model.zyUp}
          title={model.zyUpTitle}
          onclick={() => {
            void onVolChange('up');
          }}
        >▲</button
        >
        <button
          type="button"
          class="nx-vol-btn"
          disabled={!model.zyDown}
          title={model.zyDownTitle}
          onclick={() => {
            void onVolChange('down');
          }}
        >▼</button
        >
        <button
          type="button"
          class="nx-stage-btn"
          onclick={() => {
            onAddDraft();
          }}
        >加入草稿</button
        >
        <button
          type="button"
          class="nx-drop-btn"
          disabled={busy}
          onclick={() => {
            void onDrop();
          }}
        >{course.isCandidate ? '退队' : '退选'}</button
        >
      {:else}
        <select class="nx-type-select" value={selFlag} onchange={(e) => (selFlag = (e.currentTarget as HTMLSelectElement).value)}>
          {#each allowedFlags(entryBaseFlag(course)) as f}
            <option value={f}>{flagName(f)}</option>
          {/each}
        </select>
        <select class="nx-zy-select" value={String(selZy)} onchange={(e) => (selZy = parseInt((e.currentTarget as HTMLSelectElement).value) || 3)}>
          <option value="3">3志愿</option>
          <option value="2">2志愿</option>
          <option value="1">1志愿</option>
        </select>
        {@render probBtn()}
        <button class="nx-select-btn" disabled={busy} onclick={() => { void onSelect(); }}>
          {session.isQueuePhase && !course.available ? '排队选课' : '选课'}
        </button>
        <button class="nx-stage-btn" disabled={busy} onclick={() => { onAddDraft(); }}>
          加入草稿
        </button>
      {/if}
    </div>
  {:else}
    <div class="nx-mini-row">
      <span class="nx-mini-name" title="{course.name}">{course.name}</span>
      {@render selTag()}
      {#if conflictMini}
        <span class="nx-mini-conflict" title="{conflictMini.title}">{conflictMini.label}</span>
      {/if}
      {#if subText}
        <span class="nx-mini-sub" title="{subText}">{subText}</span>
      {/if}
      {#if course.xkTextNote}
        <span class="nx-mini-warn" title="{course.xkTextNote}">⚠</span>
      {/if}
      {#if miniNum}
        <span class="nx-mini-num" style="color:{miniNum.color};" title="{miniNum.title}">{miniNum.text}</span>
      {/if}
      <span class="nx-mini-actions">
        {#if course.selected}
          <button type="button" class="nx-stage-btn nx-mini-btn" onclick={() => { onAddDraft(); }}>＋草稿</button>
          <button type="button" class="nx-drop-btn nx-mini-btn" disabled={busy} onclick={() => { void onDrop(); }}>{course.isCandidate ? '退队' : '退选'}</button>
        {:else}
          <button type="button" class="nx-select-btn nx-mini-btn" disabled={busy} onclick={() => { void onSelect(); }}>
            {session.isQueuePhase && !course.available ? '排队选课' : '选课'}
          </button>
          <button type="button" class="nx-stage-btn nx-mini-btn" disabled={busy} onclick={() => { onAddDraft(); }}>＋草稿</button>
        {/if}
        <button type="button" class="nx-chev" title="展开详情" onclick={() => toggleExp()}>▸</button>
      </span>
    </div>
  {/if}
</div>
