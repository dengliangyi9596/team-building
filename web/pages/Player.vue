<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { api, notify, post, uid } from '../api';
import { useLive } from '../live';
import { ShakeDetector } from '../motion';
import { AVATARS, type InputMode } from '../../src/shared/types';
import GameBoard from '../components/GameBoard.vue';
import Leaderboard from '../components/Leaderboard.vue';
import AppIcon from '../components/AppIcon.vue';

const props = defineProps<{ code: string }>();
const info = ref<any>(null), employeeNo = ref(''), nickname = ref(''), avatar = ref(0), busy = ref(false);
const mode = ref<InputMode>('motion'), motionReady = ref(false), trialCount = ref(0), trialRemaining = ref(0);
const live = useLive(), { snapshot: state, remaining, connected, writable, synced, rtt } = live;
let detector: ShakeDetector | undefined, pending: { index: number; relativeMs: number }[] = [], actionIndex = 0;
let sending = false, localRound = '', trialUntil = 0, trialEvents = 0, lastRelative = -10000;
let trialTimer: ReturnType<typeof setInterval> | undefined;
const isShakeOpen = computed(() => state.value?.match?.kind === 'shake' && state.value.match.round?.status === 'open' && writable.value && !document.hidden);
const myRank = computed(() => state.value?.match?.rankings.find(p => p.participantId === state.value?.me?.id));
const tierName = (tier: number) => ['', '一等奖', '二等奖', '三等奖', '安慰奖'][tier];
async function joinActivity() {
  busy.value = true;
  try {
    const result = await post(`/join/${props.code}`, { employeeNo: employeeNo.value, nickname: nickname.value, avatar: avatar.value });
    await live.connect(result.activityId, 'player');
    info.value.hasCredential = true;
  } catch {} finally { busy.value = false; }
}
async function choose(choice: number) {
  const r = state.value?.match?.round;
  if (!r) return;
  busy.value = true;
  try { await live.emit('answer', { roundId: r.id, requestId: uid(), choice }); await live.refresh(); }
  catch {} finally { busy.value = false; }
}
async function answerText(answer: string) {
  const r = state.value?.match?.round;
  if (!r || busy.value) return;
  busy.value = true;
  try { await live.emit('answer-text', { roundId: r.id, requestId: uid(), answer }); await live.refresh(); }
  catch {} finally { busy.value = false; }
}
function recordAction() {
  if (trialUntil > performance.now()) { trialCount.value++; return; }
  if (!isShakeOpen.value || !synced.value || !state.value?.match?.round) return;
  const round = state.value.match.round;
  const relativeMs = Math.round(live.serverNow() - round.openedAt!);
  if (relativeMs - lastRelative < state.value.config.minShakeIntervalMs) return;
  if (mode.value === 'motion' && !motionReady.value) return;
  lastRelative = relativeMs;
  pending.push({ index: ++actionIndex, relativeMs });
}
async function flush() {
  if (sending || !pending.length || !isShakeOpen.value) return;
  const round = state.value!.match!.round!, actions = pending.splice(0, 8);
  sending = true;
  try {
    const result = await live.emit<{ count: number }>('shake', { roundId: round.id, requestId: uid(), actions });
    actionIndex = Math.max(actionIndex, result.count);
  } catch {
    // No automatic replay after a timeout or reconnect: only server-confirmed actions count.
    pending = [];
    const accepted = state.value?.match?.round?.myCount ?? 0;
    actionIndex = accepted;
    try { await live.refresh(); actionIndex = state.value?.match?.round?.myCount ?? 0; } catch {}
  } finally { sending = false; }
}
function sensorSeen() { trialEvents++; }
async function enableMotion() {
  if (trialRemaining.value > 0) return;
  detector?.stop();
  trialCount.value = 0; trialEvents = 0; motionReady.value = false;
  detector = new ShakeDetector(state.value?.config.motionThreshold ?? 8, state.value?.config.minShakeIntervalMs ?? 160,
    () => { if (mode.value === 'motion') recordAction(); });
  try {
    await detector.enable();
    mode.value = 'motion'; trialUntil = performance.now() + 5000; trialRemaining.value = 5;
    window.addEventListener('devicemotion', sensorSeen);
    trialTimer = setInterval(() => {
      trialRemaining.value = Math.max(0, Math.ceil((trialUntil - performance.now()) / 1000));
      if (trialRemaining.value === 0) {
        clearInterval(trialTimer); window.removeEventListener('devicemotion', sensorSeen);
        motionReady.value = trialEvents > 0 && trialCount.value > 0;
        notify(motionReady.value ? '体感体验完成，可以点击准备' : '未检测到有效往返摇动，请检查权限或改用点击体验');
      }
    }, 100);
  } catch (error) { notify(error instanceof Error ? error.message : '无法开启体感'); }
}
async function ready() {
  if (state.value?.match?.kind === 'shake' && mode.value === 'motion' && !motionReady.value) { notify('请先开启体感并完成 5 秒体验'); return; }
  if (!synced.value) { notify('正在校时，请稍后再准备'); return; }
  busy.value = true;
  try { await live.emit('ready', { mode: mode.value, rtt: rtt.value }); await live.refresh(); }
  catch {} finally { busy.value = false; }
}
watch(() => state.value?.match?.round?.id, value => {
  if (value !== localRound) { pending = []; lastRelative = -10000; actionIndex = state.value?.match?.round?.myCount ?? 0; localRound = value ?? ''; }
});
watch(connected, value => { if (!value) { pending = []; motionReady.value = false; } });
watch(() => state.value?.me?.mode, value => { if (value) mode.value = value; });
watch(() => state.value?.match?.round?.status, status => { if (status !== 'open') pending = []; });
const flushTimer = setInterval(() => { void flush(); }, 180);
onMounted(async () => {
  try {
    info.value = await api(`/join/${props.code}`);
    if (info.value.hasCredential) await live.connect(info.value.id, 'player');
  } catch {}
});
onUnmounted(() => {
  clearInterval(flushTimer); clearInterval(trialTimer); detector?.stop(); window.removeEventListener('devicemotion', sensorSeen);
});
</script>
<template>
  <main class="player-shell">
    <header class="brand-line"><a href="/" class="brand">一起玩<span>PLAY TOGETHER</span></a><span class="badge">{{ info?.rehearsal ? '演练活动' : '团建现场' }}</span></header>
    <template v-if="!info?.hasCredential">
      <section class="join-hero"><div class="join-mark" aria-hidden="true"><AppIcon name="cards" :size="54" /><span>LET’S PLAY</span></div><p class="eyebrow">YOUR GOOD TIME STARTS HERE</p><h1>{{ info?.name || '美好时光，一起加入' }}</h1><p>{{ info?.theme || '答题、摇动、翻牌，快乐即将开场。' }}</p><div class="join-game-icons" aria-hidden="true"><AppIcon name="quiz" :size="17" /><span>动动脑</span><i></i><AppIcon name="phone" :size="17" /><span>动动手</span><i></i><AppIcon name="cards" :size="17" /><span>碰好运</span></div></section>
      <form class="panel join-form" @submit.prevent="joinActivity">
        <div class="section-heading"><h2>给快乐，留个名字。</h2><span class="badge">扫码入场</span></div>
        <label>工号<input v-model="employeeNo" autocomplete="off" maxlength="40" placeholder="完整工号，保留前导 0" required /></label>
        <label>显示昵称<input v-model="nickname" maxlength="16" placeholder="大家怎么称呼你？" required /></label>
        <fieldset class="avatar-fieldset"><legend>选一个今日搭子</legend>
        <div class="avatar-picker"><button v-for="(icon, index) in AVATARS" :key="icon" type="button" :aria-label="`选择头像 ${icon}`" :aria-pressed="avatar === index" :class="{ chosen: avatar === index }" @click="avatar = index">{{ icon }}<span v-if="avatar === index" class="avatar-check" aria-hidden="true">✓</span></button></div></fieldset>
        <button class="primary full" :disabled="busy || !info || info.ended || !info.joinOpen">{{ busy ? '正在领取…' : '领取凭证，加入现场 →' }}</button>
        <p class="muted">一个工号仅可领取一次。请使用自己的手机；更换浏览器或设备需由管理员解除绑定，昵称不影响身份。</p>
      </form>
    </template>
    <template v-else-if="state">
      <section class="player-identity"><span class="avatar">{{ AVATARS[state.me?.avatar ?? 0] }}</span><div><strong>{{ state.me?.nickname }}</strong><small>#{{ state.me?.shortId }} · {{ state.activity.name }}</small></div><span class="connection" :class="{ online: connected && writable }">{{ connected && writable ? '已连接' : '无操作权' }}</span></section>
      <div v-if="state.activity.rehearsal" class="rehearsal-note">演练模式 · 成绩与正式活动隔离</div>
      <GameBoard :state="state" :remaining="remaining" player :enabled="writable && connected" :busy="busy" @choose="choose" @answer-text="answerText" />
      <section v-if="!state.match || state.match.status === 'ready'" class="panel readiness">
        <div class="section-heading"><h3>开场准备</h3><span class="muted">{{ synced ? `已校时 · ${rtt}ms` : '校时中' }}</span></div>
        <template v-if="!state.match || state.match.kind === 'shake'">
          <button class="secondary full" :disabled="trialRemaining > 0 || !writable" @click="enableMotion">{{ trialRemaining ? `体感体验 ${trialRemaining} 秒 · ${trialCount} 次` : motionReady ? '✓ 体感已开启 · 可重新体验' : '开启体感 · 5 秒体验' }}</button>
          <div class="mode-choices"><label><input v-model="mode" type="radio" value="motion" />真实摇动</label><label><input v-model="mode" type="radio" value="click" />点击体验（不计奖）</label><label v-if="state.activity.rehearsal"><input v-model="mode" type="radio" value="simulation" />演练模拟</label></div>
        </template>
        <button class="primary full" :disabled="busy || !writable || !synced" @click="ready">{{ state.me?.ready ? '✓ 已准备 · 可重新确认' : '我准备好了' }}</button>
      </section>
      <button v-if="state.match?.kind === 'shake' && mode !== 'motion'" class="tap-button" :disabled="!isShakeOpen" @click="recordAction">{{ mode === 'simulation' ? '点击模拟动作 · 仅演练' : '点击冲刺 · 独立体验，不计奖' }}</button>
      <p v-if="state.match && !state.me?.inRoster && state.match.status === 'running'" class="muted centered">本局正式名单已锁定，你可体验，并从下一局争取正式奖位。{{ state.match.quizFlow === 'first-correct' ? '体验答案不参与竞速、不触发切题。' : '' }}</p>
      <div v-if="state.me?.award" class="award-banner">🎉 恭喜获得{{ tierName(state.me.award.tier) }}！后续可继续玩，正式奖位将顺延给其他同事。</div>
      <section v-if="myRank" class="mini-stats"><div><strong>{{ myRank.score }}</strong><span>{{ state.match?.kind === 'shake' ? '有效次数' : '个人积分' }}</span></div><div><strong>{{ (myRank.timeMs / 1000).toFixed(1) }}s</strong><span>排序用时</span></div><div><strong>{{ myRank.receiveSeq ?? '—' }}</strong><span>有效接收序号</span></div></section>
      <Leaderboard v-if="state.match" :rows="state.match.rankings" :kind="state.match.kind" compact :final="['finished','awarded'].includes(state.match.status)" />
      <Leaderboard v-if="state.match?.kind === 'shake' && state.match.rankings.some(p => p.inputMode === 'click')" :rows="state.match.rankings" kind="shake" experience compact :final="['finished','awarded'].includes(state.match.status)" />
    </template>
    <footer class="site-footer">一次入场，快乐不间断。<span>不加赛 · 不抽签 · 一人一奖</span></footer>
  </main>
</template>
