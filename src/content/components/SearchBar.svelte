<script lang="ts">
  import { search, onInput, onEnter, clearQuery, hasText } from '../../lib/stores/search.svelte.ts';
  import { session } from '../../lib/stores/session.svelte.ts';
  import { lc } from '../../lib/core/utils';
  import { scoreLv } from '../../lib/domain/scores';
  import type { Course } from '../../lib/domain/types';

  let suggestOpen = $state(false);
  let items = $state<Course[]>([]);
  let idx = $state(-1);
  // 联想武装：仅用户真实键入激活；jumpTo/pick 等程序性改 q 不应弹出（课表点击定位场景）
  let suggestArmed = $state(false);
  // IME 组合期（拼音/五笔候选未落字）：期间不发服务端查询、不弹联想；
  // compositionend 才按最终文本查一次（浏览器随后可能重复发 input，交给既有防抖吸收）
  let composing = $state(false);
  let blurT: ReturnType<typeof setTimeout>;

  /** 原生 input 事件是否处于 IME 组合中（Svelte 的 oninput 签名是裸 Event） */
  function isImeComposing(e: Event): boolean {
    return !!(e as InputEvent).isComposing;
  }

  /** 正在查询（store 单一真相：不改本地副本，防抖/立即/翻页/启动首查全走同一指示） */
  const busy = $derived(search.searching);

  function scoreCourse(c: Course, q: string): number {
    const name = lc(c.name);
    const code = String(c.code || '');
    const teacher = lc(c.teacher);
    let sc = -1;
    if (name.startsWith(q)) sc = 100;
    else if (name.includes(q)) sc = 80;
    else if (q.length >= 3 && code.startsWith(q)) sc = 70;
    else if (teacher.startsWith(q)) sc = 60;
    else if (teacher.includes(q)) sc = 50;
    else if (code.includes(q) && q.length >= 3) sc = 40;
    if (sc < 0) return sc;
    const tb = c._tbRef;
    if (tb && tb.count) sc += Math.min((tb.avg * 2 * Math.min(tb.count, 20)) / 20, 5);
    const sr = c._scoreRef;
    if (sr) sc += Math.min(((sr.avg - 5) * 1.5 * Math.min(sr.count, 20)) / 20, 3);
    if (c.available) sc += 2;
    return sc;
  }

  $effect(() => {
    const q = search.q.trim().toLowerCase();
    if (!q || !suggestArmed) {
      hide();
      return;
    }
    const scored: [number, Course][] = [];
    for (const c of session.allCourses) {
      const s = scoreCourse(c, q);
      if (s > 0) scored.push([s, c]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    const next = scored.slice(0, 8).map((x) => x[1]);
    const same = next.length === items.length && next.every((x, i) => x === items[i]);
    if (!same) items = next;
    idx = -1;
    suggestOpen = next.length > 0;
  });

  function hide() {
    suggestOpen = false;
    items = [];
    idx = -1;
    suggestArmed = false;
  }

  function pick(i: number) {
    const c = items[i];
    if (!c) return;
    search.q = c.name;
    hide();
    onEnter();
  }

  function hlParts(name: string, q: string) {
    const i = name.toLowerCase().indexOf(q);
    if (i < 0) return { before: name, hit: '', after: '' };
    return { before: name.slice(0, i), hit: name.slice(i, i + q.length), after: name.slice(i + q.length) };
  }

  function onKeydown(ev: KeyboardEvent) {
    if (suggestOpen && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
      ev.preventDefault();
      idx = ev.key === 'ArrowDown' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
      return;
    }
    if (ev.key === 'Enter') {
      // IME 组合确认的 Enter（keyCode 229 是 Safari/旧引擎的兜底信号）不能当提交
      if (ev.isComposing || ev.keyCode === 229) return;
      if (suggestOpen && items.length) pick(idx >= 0 ? idx : 0);
      else onEnter();
      return;
    }
    if (ev.key === 'Escape') hide();
  }
</script>

<div class="relative" style="position:relative;">
  <div class="flex items-center rounded-xl" style="position:relative;">
    <input
      type="text"
      class="nx-search"
      placeholder="搜索课程名称、教师、课程号…"
      value={search.q}
      aria-busy={busy}
      oninput={(e) => {
        // 组合期（候选窗未落字）不发查询：每敲一个字母都查既费请求，又会让联想跟着拼音串闪
        if (isImeComposing(e) || composing) return;
        onInput((e.currentTarget as HTMLInputElement).value);
        suggestArmed = true;
      }}
      oncompositionstart={() => {
        composing = true;
        hide(); // 候选窗就贴在输入框下方，联想下拉同时开着会互相遮挡/误导
      }}
      oncompositionend={(e) => {
        composing = false;
        // 组合结束按最终文本补查一次；随后浏览器可能再发一次 input，
        // 同一文本的第二次调用只会重置 500ms 防抖定时器（不会多打一次服务端）
        suggestArmed = true;
        onInput((e.currentTarget as HTMLInputElement).value);
      }}
      onkeydown={onKeydown}
      onblur={() => {
        // 保险：组合中被移焦（个别引擎可能不发 compositionend）不留粘住的 composing，
        // 否则之后所有键入都会被 if (composing) 吞掉
        composing = false;
        clearTimeout(blurT);
        blurT = setTimeout(hide, 150);
      }}
    />
    {#if hasText()}
      <button
        type="button"
        aria-label="清空搜索"
        onclick={() => {
          hide();
          clearQuery();
        }}
        style="position:absolute;right:10px;background:none;border:none;color:var(--nx-faint);font-size:16px;cursor:pointer;line-height:1;"
      >×</button
      >
    {/if}
  </div>
  {#if suggestOpen}
    <div
      class="nx-suggest show"
      style="position:absolute;top:42px;left:0;right:0;"
      onpointerdown={(e) => e.preventDefault()}
    >
      <!-- 状态行进下拉顶部：列表被拉长时它也盖不住自己（用户反馈）；
           节点仅在 searching 时渲染，role=status 于是只在搜索开始/结束时播报一次 -->
      {#if search.searching}
        <div class="nx-sg-busy" role="status" aria-live="polite">
          <span class="nx-spin"></span>
          正在搜索「{search.q.trim()}」…
        </div>
      {/if}
      {#each items as c, i (i)}
        {@const h = hlParts(c.name, search.q.trim().toLowerCase())}
        <div
          class="nx-sg-item"
          style={i === idx ? 'background:rgba(47,107,255,.07);' : ''}
          onclick={() => pick(i)}
        >
          <span class="nx-sg-name">{h.before}<b>{h.hit}</b>{h.after}</span>
          <span class="nx-sg-meta">{c.teacher || ''}{c.teacher && c.department ? ' · ' : ''}{c.department || ''}</span>
          {#if c._scoreRef}
            <span class="nx-sg-score {scoreLv(c._scoreRef.avg)}">校评 {c._scoreRef.avg.toFixed(1)}</span>
            <span class="nx-sg-cnt">{c._scoreRef.count}人</span>
          {/if}
          {#if c._tbRef && c._tbRef.count}
            <span
              class="nx-sg-star {c._tbRef.avg >= 4.5 ? 'lv-hi' : c._tbRef.avg >= 4 ? 'lv-good' : c._tbRef.avg >= 3 ? 'lv-mid' : 'lv-bad'}"
            >★{Number(c._tbRef.avg).toFixed(1)}</span
            >
            <span class="nx-sg-cnt">{c._tbRef.count}评</span>
          {:else if !c._scoreRef}
            <span class="nx-sg-norev">无点评</span>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>

