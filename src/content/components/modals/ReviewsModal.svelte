<script lang="ts">
  import { session } from '../../../lib/stores/session.svelte.ts';
  import {
    ensureIndex,
    retryIndex,
    tbIndexState,
    tbMatch,
    tbFetchReviews,
    tbCourseUrl,
    tbWriteUrl,
    tbStars,
  } from '../../../lib/reviews/reviews';
  import { keyOf } from '../../../lib/core/utils';
  import type { TbEntry } from '../../../lib/domain/types';

  let { code, seq }: { code: string; seq: string } = $props();

  const reviews = $state({
    loading: true,
    entry: null as TbEntry | null,
    results: null as { rating: number; score?: string; created_at?: string; comment?: string }[] | null,
    error: '',
  });
  /** 索引失败态：仅「failed 且 !ready（无可用缓存图）且本课无 entry」时展示，
   *  把旧版「索引失败」和「这门课没点评」同屏静默的两种情况分开（旧版连重试入口都没有） */
  let indexFailed = $state(false);
  let indexError = $state('');
  let retrying = $state(false);
  /** 重试代数：retryIndex 成功后 nonce++ → 本 effect 重跑，
   *  tbMatch 才能在重建的索引上重新匹配并拉正文（旧版成功后仍读旧的空图） */
  let nonce = $state(0);
  let runId = 0;

  $effect(() => {
    const c0 = code;
    const s0 = seq;
    // 读一次 nonce 即登记依赖：点「重试」→ 索引重拉 → 从这里整段重跑
    const n0 = nonce;
    const run = ++runId;
    void (async () => {
      reviews.loading = true;
      reviews.results = null;
      reviews.error = '';
      reviews.entry = null;
      indexFailed = false;
      indexError = '';
      const c = session.allCourses.find((x) => keyOf(x.code, x.seq) === keyOf(c0, s0)) || session.candidateCourses.find((x) => x.code === c0);
      await ensureIndex().catch(() => {});
      // 期间换了课程 / 又点了一次重试：本次结果作废，不得写别人要用的状态
      if (run !== runId || n0 !== nonce) return;
      const st = tbIndexState();
      // 判据收紧为「索引完全不可用」：已有可用缓存图（ready）时，某课查不到 entry 就是
      // 真的没点评，不能因后台 SWR 刷新失败误报「索引加载失败」
      indexFailed = st.failed && !st.ready;
      indexError = st.error;
      try {
        reviews.entry = c ? tbMatch(c) : null;
      } catch {
        /* ignored */
      }
      const e = reviews.entry;
      if (e) {
        try {
          const data = await tbFetchReviews(e.sqid);
          if (run !== runId || n0 !== nonce) return;
          reviews.results = data.results as never;
        } catch {
          if (run !== runId || n0 !== nonce) return;
          reviews.error = '点评加载失败（网络原因），稍后重试';
        }
      }
      reviews.loading = false;
    })();
  });

  async function retry() {
    if (retrying) return;
    retrying = true;
    try {
      await retryIndex();
    } finally {
      retrying = false;
    }
    nonce++;
  }
</script>

{#if reviews.loading}
  <div class="nx-modal-loading"><span class="nx-spin"></span> 正在加载点评…</div>
{:else if indexFailed && !reviews.entry}
  <div class="nx-modal-loading" style="flex-direction:column;gap:10px;">
    <span>社区点评索引加载失败{indexError ? '（' + indexError + '）' : ''}</span>
    <button type="button" class="nx-stage-btn" disabled={retrying} onclick={retry}>{retrying ? '重试中…' : '重试'}</button>
  </div>
{:else}
  {#if reviews.entry}
    <div class="nx-tb-head">
      <span class="nx-tb-avg">{Number(reviews.entry.avg).toFixed(1)}</span>
      <span class="nx-tb-starsline">
        <span class="nx-tb-stars">{tbStars(reviews.entry.avg)}</span>
        <span class="nx-tb-cnt">{reviews.entry.count} 条点评{reviews.entry.kkdw ? ' · ' + reviews.entry.kkdw : ''}</span>
      </span>
    </div>
  {:else}
    <div class="nx-tb-head nx-tb-empty">这门课在 THU选课社区还没有点评</div>
  {/if}
  <div class="nx-tb-actions-row">
    <a class="nx-tb-link" href={tbCourseUrl(reviews.entry)} target="_blank" rel="noopener noreferrer">查看课程页 ↗</a>
    <a class="nx-tb-link nx-tb-link-primary" href={tbWriteUrl(reviews.entry)} target="_blank" rel="noopener noreferrer">✎ 去写点评</a>
  </div>
  <div class="nx-tb-license">
    点评数据来自 <a href={tbCourseUrl(reviews.entry)} target="_blank" rel="noopener noreferrer">THU选课社区</a> 贡献者，以
    <a href="https://creativecommons.org/licenses/by-nc/4.0/deed.zh" target="_blank" rel="noopener noreferrer">CC BY-NC 4.0</a> 提供 · 仅限非商业用途
  </div>
  {#if reviews.error}
    <div class="nx-modal-loading">{reviews.error}</div>
  {:else if reviews.entry && reviews.results === null}
    <!-- 只在有 entry（正在拉正文）时转圈：无 entry 时 results 恒为 null，
         旧版会让「这门课还没有点评」下面永远挂一行「拉取正文…」 -->
    <div class="nx-modal-loading"><span class="nx-spin"></span> 拉取正文…</div>
  {:else if reviews.results && reviews.results.length === 0}
    <div class="nx-modal-loading">暂无点评正文</div>
  {:else if reviews.results}
    {#each reviews.results as r, i (i)}
      <div class="nx-tb-item">
        <div class="nx-tb-item-head">
          <span class="nx-tb-stars">{tbStars(r.rating)}</span>
          <span class="nx-tb-score">{Number(r.rating || 0)}</span>
          {#if r.score}<span class="nx-tb-grade">给分 {String(r.score).slice(0, 8)}</span>{/if}
          <span class="nx-tb-date">{r.created_at || ''}</span>
        </div>
        <div class="nx-tb-text">{(r.comment || '').trim()}</div>
      </div>
    {/each}
  {/if}
{/if}
