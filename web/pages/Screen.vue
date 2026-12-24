<script setup lang="ts">
import { onMounted } from 'vue';
import { post } from '../api';
import { useLive } from '../live';
import GameBoard from '../components/GameBoard.vue';
import Leaderboard from '../components/Leaderboard.vue';
import AppIcon from '../components/AppIcon.vue';
const props = defineProps<{ activityId: string }>();
const live = useLive(), { snapshot: state, remaining, connected } = live;
onMounted(async () => {
  const key = new URLSearchParams(location.hash.slice(1)).get('access');
  try {
    if (key) {
      await post(`/activities/${props.activityId}/screen-session`, { key });
      history.replaceState(null, '', location.pathname);
    }
    await live.connect(props.activityId, 'screen');
  } catch {}
});
</script>
<template>
  <main class="screen-shell" v-if="state">
    <header class="screen-header"><a class="brand" href="/">一起玩<span>GOOD TIMES, TOGETHER</span></a><div><span class="badge" v-if="state.activity.rehearsal">演练活动</span><span class="connection" :class="{ online: connected }">{{ connected ? 'LIVE' : '重新连接中' }}</span></div></header>
    <div class="screen-title"><p class="eyebrow">{{ state.activity.theme }}</p><h1>{{ state.activity.name }}</h1><p>全员个人赛 · 不加赛，不抽签 · 正式奖 16 份</p></div>
    <div class="screen-layout"><GameBoard :state="state" :remaining="remaining" /><aside>
      <Leaderboard v-if="state.match" :rows="state.match.rankings" :limit="10" :kind="state.match.kind" :final="['finished','awarded'].includes(state.match.status)" />
      <section v-if="!state.match || ['ready','finished','awarded','void'].includes(state.match.status)" class="qr-panel"><img :src="`/api/activities/${activityId}/qr`" alt="扫码输入工号加入活动" /><div><h3>扫一扫，一起玩</h3><p>输入自己的工号领取参赛凭证</p><strong>{{ state.counts.admitted }} 人入场 · {{ state.counts.online }} 人在线</strong></div></section>
    </aside></div>
    <section v-if="state.prizes.length" class="screen-prizes"><h2>今晚的幸运主角</h2><div class="prize-grid"><article v-for="p in state.prizes" :key="p.id"><span>{{ ['', '🥇 一等奖', '🥈 二等奖', '🥉 三等奖', '🎁 安慰奖'][p.tier] }}</span><strong>{{ p.nickname }}</strong><small>#{{ p.shortId }}</small></article></div></section>
    <footer class="screen-footer"><span>01 欢乐答题赛</span><span>02 摇一摇冲刺</span><span>03 幸运翻牌 × 2</span><span>握稳手机 · 保持间距 · 开心最重要</span></footer>
  </main>
  <main v-else class="loading-state"><div class="game-mark" aria-hidden="true"><AppIcon name="cards" :size="54" /></div><h2>正在连接活动现场</h2><p class="muted">请使用管理员生成的大屏专属链接。</p></main>
</template>
