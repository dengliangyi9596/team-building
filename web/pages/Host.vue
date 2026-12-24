<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api, post, uid } from '../api';
import { useLive } from '../live';
import GameBoard from '../components/GameBoard.vue';
import Leaderboard from '../components/Leaderboard.vue';
import AppIcon from '../components/AppIcon.vue';
import { CARD_STAGE_TITLES, CARD_STAGES, type GameKind } from '../../src/shared/types';
const props = defineProps<{ activityId: string; staff: { role: string; username: string } }>();
const live = useLive(), { snapshot: state, remaining, connected } = live;
const busy = ref(false), roster = ref<any[]>([]), practiceKind = ref<GameKind>('quiz');
let heartbeat: ReturnType<typeof setInterval> | undefined;
const match = computed(() => state.value?.match), round = computed(() => match.value?.round);
const quizRace = computed(() => match.value?.quizFlow === 'first-correct');
const cardProgress = computed(() => round.value?.cardProgress);
const cardStageTitle = computed(() => cardProgress.value ? CARD_STAGE_TITLES[cardProgress.value.stage] : '');
const nextCardStep = computed(() => {
  const progress = cardProgress.value;
  if (!progress) return '下一题 / 轮 →';
  return progress.stageIndex < CARD_STAGES.length - 1 ?
    `下一步：开始猜${CARD_STAGE_TITLES[CARD_STAGES[progress.stageIndex + 1]]} →` : '选择第二张牌 →';
});
const canControl = computed(() => state.value?.hostLock?.mine && connected.value && !busy.value);
async function refresh() {
  try {
    await live.refresh();
    roster.value = await api(`/activities/${props.activityId}/roster`);
  } catch {}
}
async function acquire(force = false) {
  if (force && !confirm('确认接管控场权？原主持人将失去操作权。')) return;
  try { await post(`/activities/${props.activityId}/host-lock`, { pageId: live.pageId, force }); await refresh(); } catch {}
}
async function release() {
  if (!confirm('确认释放控场权，交给其他主持人？')) return;
  try { await post(`/activities/${props.activityId}/host-release`, { pageId: live.pageId }); await refresh(); } catch {}
}
async function command(action: string, args: Record<string, unknown> = {}) {
  if (!state.value) return;
  if (['void-round', 'void-match'].includes(action)) {
    const reason = prompt(action === 'void-match' ? '请输入作废整场比赛的原因（保留原始记录）' : cardProgress.value ? '请输入本步作废原因（本步不计分，下一步仍显示前置信息）' : '请输入本题作废原因');
    if (!reason) return;
    args.reason = reason;
  } else if (['award', 'next', 'settle', 'skip-question'].includes(action) && !confirm({
    award: '确认按固定规则发放本场正式奖？颁奖后不能作废比赛。',
    next: cardProgress.value ? `${nextCardStep.value.replace(' →', '')}？` : '确认进入下一题/轮？',
    settle: '确认结算本场比赛并冻结排序依据？',
    'skip-question': round.value && match.value && round.value.index + 1 === match.value.roundCount
      ? '本题无人得分，跳过并结束本场比赛？' : '本题无人得分，确认跳过并开始下一题？',
  }[action])) return;
  busy.value = true;
  try {
    await post(`/activities/${props.activityId}/command`, { action, args, requestId: uid(), revision: state.value.activity.revision, pageId: live.pageId });
    await refresh();
  } catch {} finally { busy.value = false; }
}
onMounted(async () => {
  await live.connect(props.activityId, 'host');
  await refresh();
  heartbeat = setInterval(async () => {
    if (state.value?.hostLock?.mine) {
      try { await post(`/activities/${props.activityId}/host-lock`, { pageId: live.pageId }); } catch {}
    }
    await refresh();
  }, 5000);
});
onUnmounted(() => clearInterval(heartbeat));
</script>
<template>
  <main class="workspace-shell">
    <header class="workspace-header"><a class="brand" href="/admin">一起玩<span>HOST CONTROL</span></a><div><span class="connection" :class="{ online: connected }">{{ connected ? '实时连接正常' : '正在恢复连接' }}</span><a href="/admin" class="text-link">返回后台 ↗</a></div></header>
    <template v-if="state">
      <div class="page-heading"><div><p class="eyebrow">主持人控制台 {{ state.activity.rehearsal ? ' / 演练' : ' / 正式' }}</p><h1>{{ state.activity.name }}</h1></div><span class="badge">{{ staff.username }}</span></div>
      <section class="stats-grid"><article><span>已入场</span><strong>{{ state.counts.admitted }}</strong></article><article><span>在线参与者</span><strong>{{ state.counts.online }}</strong></article><article><span>已准备</span><strong>{{ state.counts.ready }}</strong></article><article><span>本局正式名单</span><strong>{{ state.counts.formal }}</strong></article></section>
      <section class="control-strip"><div><strong>控场权</strong><p class="muted">{{ state.hostLock?.mine ? '当前由你控场，重复指令不会重复执行。' : state.hostLock?.owner ? `${state.hostLock.owner} 正在控场，本页只读。` : '尚未被领取，请先取得控场权。' }}</p></div><button v-if="!state.hostLock?.owner" class="primary" :disabled="busy" @click="acquire()">取得控场权</button><button v-else-if="state.hostLock.mine" class="secondary" @click="release">释放并交接</button><button v-else-if="staff.role === 'admin'" class="secondary" @click="acquire(true)">管理员确认接管</button></section>
      <div class="host-layout">
        <div>
          <GameBoard :state="state" :remaining="remaining" />
          <section class="panel controls">
            <div class="section-heading"><h3>现场控场</h3><span class="muted">{{ quizRace ? '不限时 · 首位答对自动切题' : '规则已锁定 · 服务器计时' }}</span></div>
            <template v-if="!match || ['awarded','void'].includes(match.status) || match.practice && match.status === 'finished'">
              <button class="primary full" :disabled="!canControl || state.activity.nextSlot >= 4" @click="command('prepare')">{{ ['准备欢乐答题赛','准备摇一摇冲刺','准备幸运翻牌 · 第一局','准备幸运翻牌 · 第二局'][state.activity.nextSlot] || '四场正式赛已完成' }}</button>
              <div class="inline-fields"><select v-model="practiceKind"><option value="quiz">答题体验</option><option value="shake">5 秒摇动体验</option><option value="cards">翻牌体验</option></select><button class="secondary" :disabled="!canControl" @click="command('prepare', { practice: true, kind: practiceKind })">准备体验轮</button></div>
            </template>
            <template v-else>
              <template v-if="cardProgress && !cardProgress.selected">
                <p class="muted">请选定第 {{ cardProgress.cardIndex + 1 }} 张背面牌。选定后本张牌的三个步骤使用同一牌面。</p>
                <div class="card-pick-grid"><button v-for="slot in cardProgress.availablePicks" :key="slot" class="card-pick" :aria-label="`选定背面牌 ${slot + 1}`" :disabled="!canControl" @click="command('select-card', { slot })"><AppIcon name="cards" /><small>{{ slot + 1 }}</small></button></div>
              </template>
              <button v-if="round?.status === 'ready' && (!cardProgress || cardProgress.selected)" class="primary full" :disabled="!canControl" @click="command('open')">{{ match.kind === 'shake' ? '开始 3 秒倒计时 → 60 秒比赛' : cardProgress ? `开始猜${cardStageTitle}` : quizRace ? '开始看图竞速' : '开放作答 / 竞猜' }}</button>
              <template v-if="quizRace && round?.status === 'open'"><p class="muted">答对后自动开始下一题，无需手动揭晓。若暂时无人答对，可跳过本题，保留记录但不给分。</p><button class="secondary full" :disabled="!canControl" @click="command('skip-question', { roundId: round.id })">{{ round.index + 1 === match.roundCount ? '跳过本题并结束比赛' : '无人答对，手动切题' }}</button></template>
              <button v-if="!quizRace && round?.status === 'open' && match.kind !== 'shake' && !cardProgress" class="secondary full" :disabled="!canControl" @click="command('close')">提前截止本题</button>
              <button v-if="!quizRace && (round?.status === 'locked' || cardProgress && round?.status === 'open')" class="primary full" :disabled="!canControl" @click="command('reveal')">{{ cardProgress ? `截止并揭晓${cardStageTitle}` : match.kind === 'cards' ? '翻牌 · 揭晓结果' : '揭晓本轮结果' }}</button>
              <p v-if="cardProgress" class="muted">每局两张牌，共六步；不必等全员提交即可截止揭晓。超时只锁定答案，由你继续推进。</p>
              <template v-if="!quizRace && round && ['revealed','void'].includes(round.status) && match.status === 'running'">
                <button v-if="round.index + 1 < match.roundCount" class="primary full" :disabled="!canControl" @click="command('next')">{{ nextCardStep }}</button>
                <button v-else class="primary full" :disabled="!canControl" @click="command('settle')">结算本场比赛</button>
              </template>
              <button v-if="match.status === 'finished' && !match.practice" class="primary full" :disabled="!canControl" @click="command('award')">确认领奖资格榜并颁奖</button>
              <div v-if="!['awarded','void'].includes(match.status)" class="danger-zone"><button v-if="!quizRace && match.kind !== 'shake' && !['finished','awarded'].includes(match.status) && (!cardProgress || cardProgress.selected)" class="text-button" :disabled="!canControl" @click="command('void-round')">{{ cardProgress ? '作废本步' : '作废本题' }}</button><button class="text-button danger" :disabled="!canControl" @click="command('void-match')">作废整场并保留记录</button></div>
            </template>
          </section>
          <Leaderboard v-if="match" :rows="match.rankings" :kind="match.kind" :final="['finished','awarded'].includes(match.status)" />
          <Leaderboard v-if="match?.kind === 'shake' && match.rankings.some(p => p.inputMode === 'click')" :rows="match.rankings" kind="shake" experience :final="['finished','awarded'].includes(match.status)" />
        </div>
        <aside class="panel">
          <div class="section-heading"><h3>现场准备检查</h3><span class="muted">{{ roster.length }} 人名单</span></div>
          <div v-for="p in roster" :key="p.id" class="person-line"><div><strong>{{ p.nickname }}</strong><small>#{{ p.shortId }} · {{ p.employeeNo }}</small></div><span :class="p.ready ? 'status-good' : 'muted'">{{ p.ready ? '已准备' : p.online ? '在线' : p.admittedAt ? '离线' : '未入场' }}</span></div>
          <p class="muted">正式赛开始后冻结本局名单。迟到者可体验；已获正式奖者继续参加但不占后续奖位。</p>
          <div class="divider"></div><h3>领奖资格榜</h3>
          <div v-for="(p, index) in match?.rankings.filter(x => x.eligible && !x.hasAward && x.score > 0).slice(0, match.kind === 'cards' ? 3 : 5)" :key="p.participantId" class="person-line"><strong>{{ index + 1 }}. {{ p.nickname }}</strong><span>{{ p.score }} · {{ (p.timeMs / 1000).toFixed(1) }}s · #{{ p.receiveSeq }}</span></div>
          <p class="muted">同分按披露用时及接收序号处理；零分和异常不能自动发奖，正式奖不增发。</p>
        </aside>
      </div>
    </template>
  </main>
</template>
