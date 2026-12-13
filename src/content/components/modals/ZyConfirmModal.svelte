<script lang="ts">
  import { resolveZyModal } from '../../../lib/stores/modal.svelte.ts';
  import { ZY_PRI } from '../../../lib/domain/zy';
  import type { Course } from '../../../lib/domain/types';

  let { courses }: { courses: Course[] } = $props();

  let zySel: number[] = $state([]);

  /** select 值 → 志愿信号：-1 = 优先志愿（哨兵，见 domain/zy.ZY_PRI）；1/2/3 = 数值档 */
  function zyValueOf(raw: string): number {
    const n = parseInt(raw, 10);
    if (n === ZY_PRI) return ZY_PRI;
    return n > 0 ? n : 3;
  }

  $effect(() => {
    // 优先档行不会走到这里（assignZy 不进 missingZy）；无信号行默认 3 志愿，可改选「优先志愿」
    zySel = courses.map((c) => (c.zyPri ? ZY_PRI : c.zy || 3));
  });
</script>

<div class="nx-zy-hint">以下课程未能自动获取志愿信息，请手动确认：</div>
{#each courses as c, i}
  <div class="nx-zy-row">
    <span class="nx-zy-name">{c.name}</span>
    <span class="nx-zy-type">{c.typeLabel || '?'}</span>
    <select class="nx-zy-select" value={String(zySel[i] ?? 3)} onchange={(e) => { zySel[i] = zyValueOf((e.currentTarget as HTMLSelectElement).value); zySel = [...zySel]; }}>
      <option value={String(ZY_PRI)}>优先志愿</option>
      <option value="1">第1志愿</option>
      <option value="2">第2志愿</option>
      <option value="3">第3志愿</option>
    </select>
  </div>
{/each}
<div style="padding:12px 0 0;display:flex;justify-content:flex-end;">
  <button class="nx-zy-ok" onclick={() => resolveZyModal(zySel)}>确认</button>
</div>
