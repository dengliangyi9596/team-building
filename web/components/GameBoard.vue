<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import AppIcon from './AppIcon.vue';
import { CARD_STAGES, CARD_STAGE_TITLES, type Card, type Snapshot } from '../../src/shared/types';
const emit = defineEmits<{ choose: [choice: number]; 'answer-text': [answer: string] }>();
const props = defineProps<{ state: Snapshot; remaining: number; player?: boolean; enabled?: boolean; busy?: boolean }>();
const match = computed(() => props.state.match);
const round = computed(() => match.value?.round);
const quizRace = computed(() => match.value?.quizFlow === 'first-correct');
const textDraft = ref('');
watch(() => round.value?.id, () => { textDraft.value = round.value?.myTextAnswer ?? ''; }, { immediate: true });
function submitText() {
  if (!props.player || !props.enabled || props.busy || round.value?.status !== 'open' || !textDraft.value.trim()) return;
  emit('answer-text', textDraft.value);
}
function textKeydown(event: KeyboardEvent) {
  // Enter used to confirm a Chinese IME candidate must not submit the answer.
  if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault();
}
const cardProgress = computed(() => round.value?.cardProgress);
const cardText = (card: Card) => `${['♥', '♦', '♣', '♠'][card.suit]} ${['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'][card.rank]}`;
const partialCardText = computed(() => {
  const progress = cardProgress.value;
  if (progress?.suit !== undefined) return `${['♥', '♦', '♣', '♠'][progress.suit]} ?`;
  return progress?.color === 'red' ? '红色' : progress?.color === 'black' ? '黑色' : '';
});
const statusText: Record<string, string> = { ready: '等待主持人开始', countdown: '准备好，马上开始', open: '正在进行', locked: '已截止 · 等待揭晓', revealed: '答案已揭晓', void: '本轮已作废', interrupted: '服务中断 · 等待主持人处理' };
const stateLabel = computed(() => {
  if (!round.value) return '';
  if (quizRace.value) {
    if (match.value?.status === 'finished') return '本场已结束，成绩已结算';
    if (match.value?.status === 'awarded') return '本场已颁奖';
    if (round.value.status === 'open') return '不限时 · 首位答对自动切题';
  }
  if (cardProgress.value) {
    if (match.value?.status === 'finished') return '本局已结算';
    if (match.value?.status === 'awarded') return '本局已颁奖';
    if (!cardProgress.value.selected) return '等待主持人选牌';
    if (round.value.status === 'revealed') return `${CARD_STAGE_TITLES[cardProgress.value.stage]}已揭晓 · 等待主持人继续`;
  }
  return statusText[round.value.status];
});
</script>
<template>
  <section class="game-board">
    <template v-if="match && round">
      <div class="eyebrow">{{ match.practice ? '不计奖 · 体验轮' : '全员个人赛' }} <span>{{ cardProgress ? `第 ${cardProgress.cardIndex + 1} / ${cardProgress.cardCount} 张 · 第 ${cardProgress.stageIndex + 1} / 3 步` : `ROUND ${round.index + 1} / ${match.roundCount}` }}</span></div>
      <div class="board-heading"><h2>{{ match.title }}</h2><div v-if="round.deadline !== null && ['open','countdown'].includes(round.status)" class="timer">{{ Math.ceil(remaining / 1000) }}<small>秒</small></div></div>
      <p class="state-label"><i :class="{ pulsing: round.status === 'open' }"></i>{{ stateLabel }}</p>
      <div v-if="quizRace && match.lastQuizResult" class="quiz-round-result" role="status">
        <strong>第 {{ match.lastQuizResult.index + 1 }} 题 · {{ match.lastQuizResult.winner ? `${match.lastQuizResult.winner.nickname} 首个答对，获得 ${match.lastQuizResult.points} 分` : '本题已跳过，无人得分' }}</strong>
        <span>答案：{{ match.lastQuizResult.correctText }}{{ round.id !== match.lastQuizResult.roundId ? ' · 已进入下一题' : '' }}</span>
      </div>
      <template v-if="match.kind === 'quiz' && round.input === 'text'">
        <h3 class="question picture-question">{{ round.prompt }}</h3>
        <div v-if="round.image" class="quiz-picture"><img :src="round.image" alt="本题竞猜图片" /></div>
        <div v-else class="quiz-picture-waiting"><AppIcon name="quiz" :size="42" /><p>准备好了吗？图片将在开始后显示。</p></div>
        <form v-if="player" class="text-answer-form" @submit.prevent="submitText">
          <label :for="`answer-${round.id}`">输入你猜到的名称</label>
          <div class="text-answer-controls"><input :id="`answer-${round.id}`" v-model="textDraft" type="text" maxlength="80" autocomplete="off" autocapitalize="off" :spellcheck="false" enterkeyhint="send" placeholder="输入名称，点击提交" :disabled="!enabled || busy || round.status !== 'open'" @keydown="textKeydown" /><button class="primary" :disabled="!enabled || busy || round.status !== 'open' || !textDraft.trim()">{{ busy ? '提交中…' : round.myTextAnswer ? '重新提交' : '提交答案' }}</button></div>
          <p v-if="round.myTextAnswer" class="text-answer-receipt">已确认：{{ round.myTextAnswer }}<span v-if="round.status === 'open'"> · {{ quizRace ? round.myTextCorrect ? '回答正确；本局仅体验，不参与竞速' : '还没猜中，可以修改后继续提交' : '截止前可修改后重新提交' }}</span></p>
        </form>
        <div v-if="round.status === 'revealed' && !quizRace" class="explanation"><strong>正确答案：{{ round.correctText }}</strong><p v-if="round.explanation">{{ round.explanation }}</p><p v-if="player">{{ round.myTextAnswer ? round.myTextCorrect ? `答对了！获得 ${round.points} 分。` : '这次没猜中，下一题继续。' : '本题未提交，下一题继续。' }}</p></div>
        <p class="muted centered">{{ round.submitted }} / {{ match.rosterCount }} 位正式参赛者已提交</p>
        <p class="muted centered">{{ quizRace ? `不限时 · 每题首位答对得 ${round.points} 分并自动切题 · 无人答对由管理员切题` : '全员输入 · 答对计分 · 同分比较累计正确用时' }}</p>
      </template>
      <template v-else-if="match.kind !== 'shake'">
        <div v-if="cardProgress" class="card-steps"><span v-for="(stage, index) in CARD_STAGES" :key="stage" :class="{ current: cardProgress.stageIndex === index, done: cardProgress.stageIndex > index }">{{ index + 1 }} · 猜{{ CARD_STAGE_TITLES[stage] }}</span></div>
        <div v-if="match.kind === 'cards'" class="cards-stage">
          <div v-if="round.base" class="playing-card small-card" :class="{ red: round.base.suit < 2 }"><small>基准牌</small>{{ cardText(round.base) }}</div>
          <div class="playing-card" :class="round.card ? { red: round.card.suit < 2 } : partialCardText ? { red: cardProgress?.color === 'red' } : 'card-back'"><small v-if="partialCardText && !round.card">已揭晓信息</small>{{ round.card ? cardText(round.card) : partialCardText || '?' }}</div>
        </div>
        <h3 class="question">{{ cardProgress && !cardProgress.selected ? `等待选定第 ${cardProgress.cardIndex + 1} 张牌` : round.prompt }}</h3>
        <div v-if="!cardProgress || cardProgress.selected" class="options-grid">
          <button v-for="(option, index) in round.options" :key="index" class="option" :class="{ selected: round.myAnswer === index, correct: round.status === 'revealed' && round.answer === index }"
            :aria-pressed="player ? round.myAnswer === index : undefined" :disabled="!player || !enabled || busy || round.status !== 'open'" @click="$emit('choose', index)">
            <span v-if="cardProgress?.stage !== 'rank'">{{ String.fromCharCode(65 + index) }}</span>{{ option }}<b v-if="round.myAnswer === index">✓</b>
          </button>
        </div>
        <p v-if="round.status === 'revealed'" class="explanation">{{ round.explanation || `正确选项：${round.options[round.answer ?? 0]}` }}</p>
        <p v-if="cardProgress" class="muted centered">每局两张，同一张牌分三步揭晓；每步独立计分，猜错或未答也可继续。</p>
        <p class="muted centered">{{ round.submitted }} / {{ match.rosterCount }} 位正式参赛者已提交 <span v-if="player && round.myAnswer !== undefined">· 你的选择已获服务器确认</span></p>
      </template>
      <template v-else>
        <div class="shake-stage"><div class="orbit"><AppIcon name="phone" :size="64" /></div><strong v-if="player">{{ round.myCount ?? 0 }}<small>次已确认</small></strong><strong v-else>SHAKE IT!</strong><p>握稳手机，轻松摇动，保持间距</p></div>
        <div class="progress-track" role="progressbar" aria-label="摇一摇比赛进度" :aria-valuenow="Math.round(round.status === 'countdown' ? 0 : Math.min(100, Math.max(0, 100 - remaining / (match.practice ? 50 : 600))))" :aria-valuemin="0" :aria-valuemax="100"><div :style="{ width: `${round.status === 'countdown' ? 0 : Math.min(100, Math.max(0, 100 - remaining / (match.practice ? 50 : 600)))}%` }"></div></div>
        <p class="muted centered">有效次数 → 达成用时（{{ state.config.shakePrecisionMs / 1000 }} 秒精度）→ 接收序号</p>
      </template>
    </template>
    <div v-else class="welcome-board"><div class="game-mark" aria-hidden="true"><AppIcon name="cards" :size="54" /></div><p class="eyebrow">GOOD TIMES, TOGETHER</p><h2>今天，只管开心。</h2><p>答题热身 · 摇动全场 · 幸运翻牌</p><div class="game-pills"><span>01 欢乐答题</span><span>02 摇一摇</span><span>03 幸运翻牌 × 2</span></div></div>
  </section>
</template>
