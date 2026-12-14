<script lang="ts">
  import type { Flag } from '../../lib/domain/types';
  import { flagName, isSportsCourse } from '../../lib/domain/flags';
  import { probHist } from '../../lib/stores/probhist.svelte.ts';
  import { session } from '../../lib/stores/session.svelte.ts';
  import { probAt, probSeries, probYDomain, sparkPath, trendDelta, trendLabelIndices, priAt, priSeries, priDelta } from '../../lib/domain/probhist';
  import { priProb } from '../../lib/domain/probability';
  import { fmtTime, keyOf } from '../../lib/core/utils';

  let { code, seq, flag: initFlag, zy: initZy }: { code: string; seq: string; flag: Flag; zy: number } = $props();

  const key = $derived(keyOf(code, seq));
  const course = $derived(session.allCourses.find((c) => keyOf(c.code, c.seq) === key));
  const points = $derived(probHist.map[key] || []);
  const flags = $derived((course && isSportsCourse(course) ? ['ty'] : ['bx', 'xx', 'rx']) as Flag[]);

  let selFlag = $state<Flag>(initFlag);
  // selZy = 0 表示「优先任选」独立档（走 is_zyrxk=1 通道，非 1/2/3 志愿）
  let selZy = $state(initZy);

  const hasPri = $derived.by(() => {
    if (course && priProb(course)) return true;
    return (points || []).some((p) => !!priAt(p));
  });

  $effect(() => {
    if (!flags.includes(selFlag)) selFlag = flags[0]!;
    if (selZy === 0) {
      if (!hasPri) selZy = 3;
    } else if (selZy < 1 || selZy > 3) {
      selZy = 3;
    }
  });

  const series = $derived.by(() => (selZy === 0 ? priSeries(points) : probSeries(points, selFlag, selZy)));
  const delta = $derived.by(() => (selZy === 0 ? priDelta(points) : trendDelta(points, selFlag, selZy)));
  const latest = $derived.by(() => (points.length ? (selZy === 0 ? priAt(points[points.length - 1]!) : probAt(points[points.length - 1]!, selFlag, selZy)) : null));

  const W = 480;
  const H = 150;
  const PAD = 6;
  const [yMin, yMax] = $derived(probYDomain(series));
  const yOf = (p: number): number => H - PAD - ((p - yMin) / Math.max(1e-9, yMax - yMin)) * (H - PAD * 2);
  const xOf = (t: number): number => PAD + ((t - series[0]!.t) / Math.max(1, series[series.length - 1]!.t - series[0]!.t)) * (W - PAD * 2);
  const path = $derived.by(() => sparkPath(series, W, H, PAD, yMin, yMax));
  // 面积多边形：折线点 + 右下 + 左下基线（与折线同 x/y 坐标系）
  const area = $derived.by(() => (path ? `${path} ${W - PAD},${H - PAD} ${PAD},${H - PAD}` : null));
</script>

<div class="nx-modal-row">
  <div class="nx-modal-label">档位</div>
  <div class="nx-trend-tabs">
    {#each flags as f (f)}
      <button type="button" class="nx-sim-mode" class:on={selFlag === f} onclick={() => (selFlag = f)}>{flagName(f)}</button>
    {/each}
    <span class="nx-trend-zywrap">
      {#if hasPri}
        <button type="button" class="nx-sim-mode" class:on={selZy === 0} title="优先任选通道（is_zyrxk=1），独立于 1/2/3 志愿" onclick={() => (selZy = 0)}>优先</button>
      {/if}
      {#each [1, 2, 3] as z (z)}
        <button type="button" class="nx-sim-mode" class:on={selZy === z} onclick={() => (selZy = z)}>{z}志愿</button>
      {/each}
    </span>
  </div>
</div>

{#if points.length === 0}
  <div class="nx-modal-loading">暂无历史快照：志愿统计每次检查点窗口（8/12/16/20 点）到货后开始记录。</div>
{:else if series.length < 2}
  <div class="nx-modal-loading">
    仅 {series.length} 个窗口的数据（{latest ? Math.round((latest.prob >= 0 ? latest.prob : 0) * 100) + '%' : '无数据'}
    {latest && latest.prob >= 0 && latest.ratioLabel ? ' · ' + (latest.ratioLabel || '') : ''}），积累 2 个窗口后可见走势。
  </div>
{:else}
  {@const lastPct = Math.round(series[series.length - 1]!.prob * 100)}
  <div class="nx-trend-meta">
    <span class="nx-trend-cur" style="color:{latest ? latest.color : '#9aa1ac'};">当前 {lastPct}%{latest && latest.ratioLabel ? ' · ' + (latest.ratioLabel || '') : ''}</span>
    {#if delta !== null}
      <span class="nx-trend-delta {delta > 0 ? 'up' : delta < 0 ? 'down' : ''}" title="相对上一窗口">
        {delta > 0 ? '▲ +' + delta + '%' : delta < 0 ? '▼ ' + delta + '%' : '– 0%'}
      </span>
    {/if}
    <span class="nx-trend-last">最后更新 {fmtTime(points[points.length - 1]!.t)}</span>
  </div>
  {@const yMid = (yMax + yMin) / 2}
  {@const gridYs = [yOf(yMax), yOf(yMid), yOf(yMin)]}
  {@const labelIdx = trendLabelIndices(series)}
  <div class="nx-trend-plot">
    <svg class="nx-trend-chart" viewBox="0 0 {W} {H}" preserveAspectRatio="none">
      <defs>
        <linearGradient id="nxTrendArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#2f6bff" stop-opacity="0.16" />
          <stop offset="1" stop-color="#2f6bff" stop-opacity="0" />
        </linearGradient>
      </defs>
      {#each gridYs as gy}
        <line class="nx-trend-grid" x1="{PAD}" y1="{gy}" x2="{W - PAD}" y2="{gy}" />
      {/each}
      {#if area}
        <polygon class="nx-trend-area" fill="url(#nxTrendArea)" points="{area}" />
      {/if}
      {#if path}
        <polyline class="nx-trend-line" points="{path}" />
      {/if}
      {#each series as s, i (s.t)}
        <circle
          class="nx-trend-dot {i === series.length - 1 ? 'last' : ''}"
          cx="{xOf(s.t)}"
          cy="{yOf(s.prob)}"
          r={i === series.length - 1 ? 4.2 : 3}
        >
          <title>{fmtTime(s.t)} · {Math.round(s.prob * 100)}%</title>
        </circle>
      {/each}
    </svg>
    <span class="nx-trend-ylbl top" style="--y:{((yOf(yMax) / H) * 100).toFixed(2)}%;">{Math.round(yMax * 100)}%</span>
    <span class="nx-trend-ylbl mid" style="--y:{((yOf(yMid) / H) * 100).toFixed(2)}%;">{Math.round(yMid * 100)}%</span>
    <span class="nx-trend-ylbl bot" style="--y:{((yOf(yMin) / H) * 100).toFixed(2)}%;">{Math.round(yMin * 100)}%</span>
    {#each labelIdx as i (i)}
      {@const pt = series[i]!}
      <span
        class="nx-trend-lbl"
        class:hi={i === series.length - 1}
        class:edge0={i === 0}
        class:edge1={i === series.length - 1}
        style="--x:{((xOf(pt.t) / W) * 100).toFixed(2)}%;--y:{((yOf(pt.prob) / H) * 100).toFixed(2)}%;">{Math.round(pt.prob * 100)}%</span
      >
    {/each}
  </div>
  <div class="nx-trend-axis">
    <span>{fmtTime(series[0]!.t)}</span>
    <span>{fmtTime(series[Math.floor((series.length - 1) / 2)]!.t)}</span>
    <span>{fmtTime(series[series.length - 1]!.t)}</span>
  </div>
  <div class="nx-trend-foot">按检查点窗口（8/12/16/20 点）记录志愿统计快照 · 保留最近 60 窗口（约 15 天）</div>
{/if}
