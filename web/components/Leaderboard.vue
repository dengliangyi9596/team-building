<script setup lang="ts">
import { computed } from 'vue';
import { AVATARS, type Ranking } from '../../src/shared/types';
const props = defineProps<{ rows: Ranking[]; kind?: string; compact?: boolean; final?: boolean; experience?: boolean; limit?: number }>();
const visible = computed(() => props.rows.filter(p => props.kind !== 'shake' ||
  (props.experience ? p.inputMode === 'click' : p.inputMode === 'motion' || p.inputMode === 'simulation'))
  .slice(0, props.limit ?? (props.compact ? 5 : 100)));
</script>
<template>
  <section class="leaderboard">
    <div class="section-heading"><h3>{{ experience ? '点击体验榜 · 不计奖' : final ? '最终个人榜' : '个人排行榜' }}</h3><span class="muted">{{ final ? '已保存结算依据' : '赛中名次暂定' }}</span></div>
    <div v-if="!visible.length" class="empty">成绩还没产生，好戏即将开始。</div>
    <div v-for="(row, index) in visible" :key="row.participantId" class="rank-row">
      <span class="rank-number" :class="{ medal: index < 3 }">{{ String(index + 1).padStart(2, '0') }}</span>
      <span class="avatar">{{ AVATARS[row.avatar] }}</span>
      <div class="rank-person"><strong>{{ row.nickname }}</strong><small>#{{ row.shortId }} <span v-if="row.hasAward">· 已获正式奖</span><span v-else-if="!row.eligible">· 体验</span></small></div>
      <div class="rank-score"><strong>{{ row.score }}<small>{{ kind === 'shake' ? ' 次' : ' 分' }}</small></strong><small>{{ (row.timeMs / 1000).toFixed(1) }} 秒 · 序号 {{ row.receiveSeq ?? '—' }}</small></div>
    </div>
  </section>
</template>
