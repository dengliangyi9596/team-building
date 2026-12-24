<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, notify, post, uid } from '../api';
import { CARD_STAGE_TITLES, GAME_TITLES, SCORE_PER_ANSWER, type CardStage, type GameConfig, type Question, type Snapshot } from '../../src/shared/types';
import { pictureQuestions } from '../../src/shared/quiz';
import { workplaceQuestions } from '../../src/shared/quiz-packs';
import { prepareQuizImage } from '../quiz-image';
import AppIcon from '../components/AppIcon.vue';
import GameArtwork from '../components/GameArtwork.vue';
import ActivitySelect from '../components/ActivitySelect.vue';
import QuizPackPreview from '../components/QuizPackPreview.vue';
const props = defineProps<{ staff: { role: string; username: string } }>();
const emit = defineEmits<{ logout: [] }>();
const activities = ref<any[]>([]), selected = ref(''), state = ref<Snapshot | null>(null);
const tab = ref('overview'), busy = ref(false), roster = ref<any[]>([]), audit = ref<any[]>([]);
const config = ref<{ name: string; theme: string; joinOpen: boolean; active: boolean; config: GameConfig } | null>(null);
const isTextQuiz = computed(() => !!config.value?.config.quiz.length && config.value.config.quiz.every(question => question.input === 'text'));
const quizPackPreviewOpen = ref(false);
const newName = ref('一起玩 · 团建现场'), newRehearsal = ref(true), rosterText = ref(''), screenUrl = ref('');
const tabs = computed(() => props.staff.role === 'admin' ? [
  ['overview', '活动概览'], ['roster', '参赛人员'], ['content', '规则与题库'], ['prizes', '领奖记录'], ['audit', '操作日志'],
] : [['overview', '活动概览'], ['roster', '参赛人员']]);
const joinUrl = computed(() => state.value ? `${location.origin}/join/${state.value.activity.code}` : '');
const isFrozen = computed(() => {
  const m = state.value?.match;
  return !!m && !(m.status === 'awarded' || m.status === 'void' || m.practice && m.status === 'finished');
});
const tierName = (tier: number) => ['', '一等奖', '二等奖', '三等奖', '安慰奖'][tier];
async function loadList() {
  activities.value = await api('/activities');
  if (!selected.value && activities.value.length) selected.value = activities.value[0].id;
}
async function refresh() {
  if (!selected.value) return;
  state.value = await api(`/activities/${selected.value}/snapshot`);
  roster.value = await api(`/activities/${selected.value}/roster`);
}
async function selectActivity(id: string) {
  selected.value = id; config.value = null; screenUrl.value = ''; busy.value = true;
  try {
    await refresh();
    if (props.staff.role === 'admin') {
      config.value = await api(`/activities/${id}/config`);
      audit.value = await api(`/activities/${id}/audit`);
    }
  } catch {} finally { busy.value = false; }
}
async function createActivity() {
  busy.value = true;
  try {
    const created = await post('/activities', { name: newName.value, rehearsal: newRehearsal.value });
    await loadList(); await selectActivity(created.id); notify('活动已创建，请导入工号名单');
  } catch {} finally { busy.value = false; }
}
async function importRoster() {
  const rows = rosterText.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const [employeeNo = '', ...name] = line.split(/[,，\t]/);
    return { employeeNo: employeeNo.trim(), name: name.join(' ').trim() };
  });
  busy.value = true;
  try { await post(`/activities/${selected.value}/roster`, { rows }); rosterText.value = ''; await refresh(); notify('工号名单已导入，已有工号不会重复创建'); }
  catch {} finally { busy.value = false; }
}
async function revoke(p: any) {
  const reason = prompt(`清除 ${p.nickname}（工号 ${p.employeeNo}）的参赛凭证。\n旧设备将立即失去提交资格，成绩和获奖记录保留。\n请输入原因：`);
  if (!reason || !confirm('确认清除并允许此工号重新领取凭证？')) return;
  busy.value = true;
  try {
    await post(`/activities/${selected.value}/revoke`, { participantId: p.id, version: p.version, reason, requestId: uid() });
    await refresh(); notify('旧凭证已撤销，该工号可重新进入');
  } catch {} finally { busy.value = false; }
}
async function saveConfig() {
  busy.value = true;
  try {
    if (config.value) config.value.config.quizFlow = isTextQuiz.value ? 'first-correct' : 'timed';
    await api(`/activities/${selected.value}/config`, { method: 'PUT', body: JSON.stringify(config.value) });
    await refresh(); notify('配置已保存，下场比赛准备时锁定');
  } catch {} finally { busy.value = false; }
}
function usePictureExamples() {
  if (!config.value || isFrozen.value || !confirm('将替换当前编辑中的题库为 8 道看图输入示例，保存后下场生效。确认继续？')) return;
  config.value.config.quiz = pictureQuestions();
  config.value.config.quizFlow = 'first-correct';
  config.value.config.contentReviewed = false;
}
function useWorkplacePack() {
  if (!config.value || isFrozen.value || busy.value || state.value?.activity.ended) return;
  if (!confirm('将当前编辑中的题库替换为这 10 道题。原配置在保存前不变，已开始或已结束的比赛不受影响。确认载入？')) return;
  config.value.config.quiz = workplaceQuestions();
  config.value.config.quizFlow = 'first-correct';
  config.value.config.contentReviewed = false;
  quizPackPreviewOpen.value = false;
  notify('已载入 10 道题，请审核后保存配置');
}
function changeQuestionType(question: Question) {
  if (question.input === 'text') {
    question.options = []; question.answer = 0; question.acceptedAnswers ??= [];
  } else {
    question.options = ['', '', '', '']; question.answer = 0;
  }
  if (config.value) config.value.config.contentReviewed = false;
}
async function uploadQuestionImage(event: Event, question: Question) {
  const input = event.target as HTMLInputElement, file = input.files?.[0];
  if (!file || isFrozen.value || busy.value || !config.value || state.value?.activity.ended) return;
  const activityId = selected.value;
  busy.value = true;
  try {
    let image: Blob;
    try { image = await prepareQuizImage(file); }
    catch (error) { notify(error instanceof Error ? error.message : '无法读取图片，请换一张重试'); return; }
    const result = await api<{ url: string }>(`/activities/${activityId}/images`, {
      method: 'POST', headers: { 'Content-Type': image.type }, body: image,
    });
    if (selected.value === activityId && config.value.config.quiz.includes(question)) {
      question.image = result.url;
      config.value.config.contentReviewed = false;
    }
  } catch {} finally { busy.value = false; input.value = ''; }
}
async function toggleJoin() {
  busy.value = true;
  try { await post(`/activities/${selected.value}/join-status`, { open: !state.value?.activity.joinOpen }); await refresh(); }
  catch {} finally { busy.value = false; }
}
async function createScreenLink() {
  if (screenUrl.value && !confirm('重新生成将撤销此前的大屏访问凭据，确认继续？')) return;
  try { screenUrl.value = (await post(`/activities/${selected.value}/screen-key`)).url; } catch {}
}
async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); notify('已复制链接'); } catch { notify('浏览器不支持复制，请手动选择链接'); }
}
async function claimPrize(id: string) {
  if (!confirm('已核对本人并确认线下奖品已领取？')) return;
  try { await post(`/activities/${selected.value}/prizes/${id}/claim`); await refresh(); } catch {}
}
async function finish() {
  if (!confirm('确认结束活动，生成剩余已入场人员的安慰奖名单，并关闭参与权限？')) return;
  busy.value = true;
  try { await post(`/activities/${selected.value}/finish`, { requestId: uid() }); await refresh(); await loadList(); }
  catch {} finally { busy.value = false; }
}
async function showTab(value: string) {
  tab.value = value;
  try { await refresh(); if (value === 'audit') audit.value = await api(`/activities/${selected.value}/audit`); } catch {}
}
onMounted(async () => { try { await loadList(); if (selected.value) await selectActivity(selected.value); } catch {} });
</script>
<template>
  <div class="admin-shell">
    <aside class="sidebar">
      <a href="/" class="brand">一起玩<span>EVENT STUDIO</span></a>
      <p class="sidebar-caption">活动工作台</p>
      <nav class="sidebar-nav" aria-label="工作台导航"><button v-for="[value, label] in tabs" :key="value" class="nav-item" :class="{ active: tab === value }" :aria-current="tab === value ? 'page' : undefined" @click="showTab(value)"><AppIcon :name="value" />{{ label }}<span v-if="tab === value" class="nav-active-dot" aria-hidden="true"></span></button></nav>
      <div class="sidebar-note"><p>把工作放一放，<br />把快乐排上日程。</p><small>GOOD TIMES, TOGETHER</small></div>
      <div class="sidebar-bottom"><span class="avatar"><AppIcon name="roster" :size="20" /></span><div><strong>{{ staff.username }}</strong><small>{{ staff.role === 'admin' ? '活动管理员' : '主持人' }}</small></div><button class="text-button logout-button" aria-label="退出登录" title="退出登录" @click="emit('logout')"><AppIcon name="logout" :size="18" /><span class="logout-label">退出</span></button></div>
    </aside>
    <main class="admin-main">
      <header class="admin-topbar"><span>工作台 <span class="breadcrumb-divider">/</span> <strong>{{ tabs.find(x => x[0] === tab)?.[1] }}</strong></span><span class="topbar-note"><span class="status-dot"></span>一起玩 · EVENT STUDIO</span></header>
      <div class="page-heading"><div><p class="eyebrow">LET THE GOOD TIMES BEGIN</p><h1>{{ tab === 'overview' ? '把现场，交给快乐。' : tabs.find(x => x[0] === tab)?.[1] }}</h1><p class="muted">个人赛 · 四场独立评奖 · 共 16 个正式奖位</p></div><ActivitySelect :model-value="selected" :activities="activities" :disabled="busy" @update:model-value="selectActivity" /></div>
      <template v-if="tab === 'overview'">
        <section v-if="state" class="overview-hero"><div class="overview-hero-copy"><span class="badge">{{ state.activity.rehearsal ? '演练活动 · 放心预演，尽兴开场' : '正式活动' }}</span><h2>{{ state.activity.name }}</h2><p>{{ state.activity.theme }}</p><div class="hero-actions"><a class="primary" :href="`/host/${selected}`">进入主持人控制台<AppIcon name="arrow" :size="17" /></a><button v-if="staff.role === 'admin'" class="secondary" :disabled="busy || state.activity.ended" @click="toggleJoin">{{ state.activity.joinOpen ? '关闭新入场' : '开放新入场' }}</button></div><span class="hero-status"><span class="status-dot" :class="{ inactive: state.activity.ended || !state.activity.joinOpen }"></span>{{ state.activity.ended ? '活动已结束' : state.activity.joinOpen ? '入场通道已开放，等待快乐集合' : '入场通道已关闭' }}</span></div><GameArtwork compact /></section>
        <section v-if="state" class="stats-grid"><article><div class="stat-label"><span>已入场人数</span><AppIcon name="roster" :size="19" /></div><strong>{{ state.counts.admitted }}<small>人</small></strong><p>每个工号，一个专属席位</p></article><article><div class="stat-label"><span>当前在线</span><AppIcon name="live" :size="19" /></div><strong>{{ state.counts.online }}<small>人</small></strong><p>此刻，和大家一起在线</p></article><article><div class="stat-label"><span>已发正式奖</span><AppIcon name="prizes" :size="19" /></div><strong>{{ state.prizes.filter(p => p.tier < 4).length }}<small>/ 16</small></strong><p>一等奖 2 · 二等奖 4 · 三等奖 10</p></article><article><div class="stat-label"><span>正式比赛进度</span><AppIcon name="overview" :size="18" /></div><strong>{{ state.activity.nextSlot }}<small>/ 4 场</small></strong><p>{{ state.activity.ended ? '活动已结束' : state.match?.title || '美好时光，即将开场' }}</p></article></section>
        <div v-if="state" class="two-columns"><section class="panel entry-panel"><div class="section-heading"><h3>把大家，聚在一起</h3><button class="text-button" @click="refresh">刷新状态</button></div><div class="entry-row"><span class="entry-icon"><AppIcon name="phone" /></span><div><strong>手机参与页</strong><small class="selectable">{{ joinUrl }}</small></div><button class="secondary" @click="copy(joinUrl)">复制链接</button></div><div class="entry-row"><span class="entry-icon peach"><AppIcon name="screen" /></span><div><strong>现场大屏</strong><small>只读专属链接，安心投屏</small></div><button v-if="staff.role === 'admin'" class="secondary" @click="createScreenLink">生成链接</button></div><div v-if="screenUrl" class="generated-link"><input aria-label="大屏专属链接" readonly :value="screenUrl" /><a class="secondary" :href="screenUrl" target="_blank" rel="noopener">打开</a></div><p class="muted entry-note">大屏链接仅交给投屏人员；参赛者请使用活动二维码。</p></section><section class="panel quick-qr"><div class="qr-frame"><img :src="`/api/activities/${selected}/qr`" alt="活动入场二维码" /></div><div><p class="eyebrow">SCAN. JOIN. PLAY.</p><h3>扫一下，快乐就位。</h3><p class="muted">输入工号，领取专属凭证<br />一次入场，全程参与</p><span class="qr-footnote">更换设备请联系管理员</span></div></section></div>
        <section v-if="state" class="panel program-panel"><div class="section-heading"><div><p class="eyebrow">THE PLAYLIST</p><h3>今晚的快乐路线</h3></div><span class="muted">一人一奖，好运接力</span></div><div class="program-grid"><article v-for="(kind, index) in ['quiz','shake','cards','cards']" :key="index" :class="{ completed: state.activity.nextSlot > index, 'program-current': !state.activity.ended && state.activity.nextSlot === index }"><div class="program-top"><span class="program-order">0{{ index + 1 }}</span><AppIcon :name="kind === 'shake' ? 'phone' : kind" :size="22" /></div><h3>{{ GAME_TITLES[kind as keyof typeof GAME_TITLES] }}{{ kind === 'cards' ? ` · ${index - 1}` : '' }}</h3><p>{{ index < 2 ? '1 个二等奖 + 4 个三等奖' : '一、二、三等奖各 1 个' }}</p><small><span class="program-status-dot"></span>{{ state.activity.nextSlot > index ? '已完成颁奖' : state.activity.nextSlot === index && !state.activity.ended ? state.match && !['awarded','void'].includes(state.match.status) && !state.match.practice ? '本场进行中' : '下一场 · 等待开场' : '等待开场' }}</small></article></div><p class="muted program-note">已获正式奖的同事可继续参与，后续奖位将顺延。</p></section>
        <section v-if="staff.role === 'admin'" class="panel"><div class="section-heading"><h3>新建活动</h3><span class="muted">正式与演练数据独立</span></div><form class="inline-fields" @submit.prevent="createActivity"><input v-model="newName" maxlength="80" placeholder="活动名称" required /><label class="checkbox"><input v-model="newRehearsal" type="checkbox" />演练活动</label><button class="primary" :disabled="busy">创建活动</button></form></section>
      </template>
      <section v-if="tab === 'roster' && state" class="panel"><div class="section-heading"><h3>参赛名单 · {{ roster.length }} 人</h3><button class="secondary" @click="refresh">刷新</button></div><form v-if="staff.role === 'admin'" class="roster-import" @submit.prevent="importRoster"><label>批量导入工号<textarea v-model="rosterText" rows="4" placeholder="每行：工号,姓名（姓名可选）&#10;0001,小林&#10;0002,小陈" required></textarea></label><p class="muted">支持从表格复制两列（工号、姓名）；工号按文本保存，保留前导 0。比赛中不可改名单。</p><button class="primary" :disabled="busy || isFrozen">导入名单</button></form><div class="table-wrap"><table><thead><tr><th>工号 / 姓名</th><th>昵称 / 编号</th><th>凭证</th><th>连接</th><th>准备</th><th v-if="staff.role === 'admin'">操作</th></tr></thead><tbody><tr v-for="p in roster" :key="p.id"><td><strong>{{ p.employeeNo }}</strong><small>{{ p.name || '未填写姓名' }}</small></td><td>{{ p.nickname }}<small>#{{ p.shortId }}</small></td><td><span class="badge" :class="{ green: p.issued }">{{ p.issued ? '已领取' : '可领取' }}</span></td><td>{{ p.online ? '在线' : p.admittedAt ? '离线' : '未入场' }}</td><td>{{ p.ready ? '已准备' : '—' }}</td><td v-if="staff.role === 'admin'"><button class="text-button danger" :disabled="busy || !p.issued" @click="revoke(p)">清除凭证</button></td></tr></tbody></table></div><p class="muted">清除只撤销访问凭证，不删除参赛者、历史成绩或获奖记录。工号冒用仍须人工核对。</p></section>
      <form v-if="tab === 'content' && config && staff.role === 'admin'" @submit.prevent="saveConfig">
        <section class="panel"><div class="section-heading"><h3>活动与公平规则</h3><span class="badge">{{ isFrozen ? '比赛已准备，配置冻结' : '可编辑' }}</span></div><fieldset :disabled="isFrozen || busy || state?.activity.ended"><div class="form-grid"><label>活动名称<input v-model="config.name" maxlength="80" required /></label><label>活动标语<input v-model="config.theme" maxlength="160" /></label><label v-if="!isTextQuiz">旧式答题时长（秒）<input v-model.number="config.config.quizDurationSec" type="number" min="5" max="60" /></label><label>摇动最小间隔（毫秒）<input v-model.number="config.config.minShakeIntervalMs" type="number" min="160" max="1000" /></label><label>摇动检测阈值<input v-model.number="config.config.motionThreshold" type="number" min="3" max="25" step="0.5" /></label><label>摇动达成时间显示 / 排序精度<select v-model.number="config.config.shakePrecisionMs"><option :value="100">0.1 秒</option><option :value="200">0.2 秒</option><option :value="500">0.5 秒</option></select></label></div><label class="checkbox"><input v-model="config.config.contentReviewed" type="checkbox" />组织者已审核题目、答案、分值和轮次</label><label class="checkbox"><input v-model="config.config.motionValidated" type="checkbox" />已完成代表机型体感、校时及参数验收</label><p class="muted">看图竞速不设倒计时，首位答对自动切题；同分按累计正确用时（0.1 秒）及接收序号排序。正式摇一摇固定 60 秒，奖品数量保持不变。</p></fieldset></section>
        <section class="panel">
          <div class="section-heading"><h3>欢乐答题 · 看图猜名 · {{ config.config.quiz.length }} 题</h3><div class="question-editor-actions"><button type="button" class="secondary" @click="quizPackPreviewOpen = true">预览打工人题库 · 10 题</button><button type="button" class="secondary" :disabled="isFrozen || busy || state?.activity.ended" @click="usePictureExamples">使用看图示例</button><button type="button" class="secondary" :disabled="isFrozen || busy || state?.activity.ended || config.config.quiz.length >= 30" @click="config.config.quiz.push({ input: 'text', prompt: '看图猜名称', image: '', acceptedAnswers: [], options: [], answer: 0, explanation: '' })">添加题目</button></div></div>
          <p class="muted">{{ isTextQuiz ? `所有人同时看图输入，不限时。每题首位答对得 ${SCORE_PER_ANSWER} 分并立即切题；无人答对由管理员手动切题。` : '当前含旧选择题，保留限时答题流程。全部改为看图输入并保存后，新比赛启用首位答对自动切题。' }}题图请勿包含答案文字。</p>
          <fieldset :disabled="isFrozen || busy || state?.activity.ended">
            <article v-for="(q, index) in config.config.quiz" :key="index" class="question-editor">
              <div class="section-heading"><strong>题目 {{ index + 1 }}</strong><button type="button" class="text-button danger" :disabled="config.config.quiz.length <= 1" @click="config.config.quiz.splice(index, 1)">删除</button></div>
              <div class="form-grid"><label>题目类型<select :value="q.input || 'choice'" @change="q.input = ($event.target as HTMLSelectElement).value as 'choice' | 'text'; changeQuestionType(q)"><option value="choice">选择题（兼容旧题库）</option><option value="text">看图输入</option></select></label><label>题目提示<input v-model="q.prompt" maxlength="500" required /></label></div>
              <template v-if="q.input === 'text'">
                <div class="question-image-editor"><img v-if="q.image" :src="q.image" alt="题图预览" /><label class="image-upload-label">{{ q.image ? '更换题图' : '上传题图' }}<input type="file" accept="image/jpeg,image/png,image/webp" @change="uploadQuestionImage($event, q)" /><span class="muted">JPG / PNG / WebP，自动缩小并转为 JPEG；上传后仍需保存配置。</span></label></div>
                <label>标准答案及可接受别名<textarea :value="q.acceptedAnswers?.join('\n') ?? ''" rows="3" maxlength="810" placeholder="第一行填写标准答案，其余每行一个别名，最多 10 行&#10;自行车&#10;单车&#10;脚踏车" required @change="q.acceptedAnswers = ($event.target as HTMLTextAreaElement).value.split(/\r?\n/).map(value => value.trim()).filter(Boolean)"></textarea></label>
                <p class="muted answer-editor-help">只接受标准答案与列出的别名，不做模糊猜测。忽略空格、全半角和英文大小写差异。</p>
              </template>
              <template v-else>
                <div class="form-grid"><label v-for="(_, option) in q.options" :key="option">选项 {{ String.fromCharCode(65 + option) }}<input v-model="q.options[option]" maxlength="180" required /></label></div>
                <label>正确选项<select v-model.number="q.answer"><option v-for="(_, option) in q.options" :key="option" :value="option">{{ String.fromCharCode(65 + option) }}</option></select></label>
              </template>
              <label>揭晓说明<input v-model="q.explanation" maxlength="1000" /></label>
            </article>
          </fieldset>
        </section>
        <section class="panel"><div class="section-heading"><h3>幸运翻牌 · 每局两张牌</h3><span class="badge">每张三步 · 每局共六步</span></div><fieldset :disabled="isFrozen || busy || state?.activity.ended"><div v-for="(r, index) in config.config.cards" :key="r.type" class="inline-fields card-editor"><span>第 {{ index + 1 }} 步 · 猜{{ CARD_STAGE_TITLES[r.type as CardStage] }}</span><label>作答秒数<input v-model.number="r.durationSec" type="number" min="5" max="30" /></label><label>每步固定分值<input :value="SCORE_PER_ANSWER" type="number" readonly /></label></div><p class="muted">主持人从洗好的背面牌中点选，每张依次猜红黑 → 对应颜色的两种花色 → A～K 点数，分步揭晓。每步猜中 {{ SCORE_PER_ANSWER }} 分，每局六步满分 {{ SCORE_PER_ANSWER * 6 }} 分；两局独立评奖，体验局也执行完整六步。</p><p class="muted">无需等待全员答完，主持人可随时截止并揭晓；未提交本步不得分，下一步可继续参加。两张牌共用以上时长设置。</p></fieldset><button class="primary" :disabled="busy || isFrozen || state?.activity.ended">保存配置与内容</button></section>
      </form>
      <QuizPackPreview v-if="quizPackPreviewOpen && config && staff.role === 'admin'" :disabled="isFrozen || busy || state?.activity.ended" @close="quizPackPreviewOpen = false" @apply="useWorkplacePack" />
      <section v-if="tab === 'prizes' && state" class="panel"><div class="section-heading"><h3>奖品与领取登记</h3><button v-if="!state.activity.ended" class="primary" :disabled="busy || state.activity.nextSlot < 4" @click="finish">结束活动并生成安慰奖</button></div><div class="prize-caps"><span>一等奖 {{ state.prizes.filter(p => p.tier === 1).length }} / 2</span><span>二等奖 {{ state.prizes.filter(p => p.tier === 2).length }} / 4</span><span>三等奖 {{ state.prizes.filter(p => p.tier === 3).length }} / 10</span><span>安慰奖 {{ state.prizes.filter(p => p.tier === 4).length }} 份</span></div><div class="table-wrap"><table><thead><tr><th>参赛者</th><th>奖项</th><th>领取状态</th><th>操作</th></tr></thead><tbody><tr v-for="p in state.prizes" :key="p.id"><td>{{ p.nickname }}<small>#{{ p.shortId }}</small></td><td>{{ tierName(p.tier) }}</td><td>{{ p.claimedAt ? new Date(p.claimedAt).toLocaleString() : '待领取' }}</td><td><button class="secondary" :disabled="!!p.claimedAt" @click="claimPrize(p.id)">核对并登记领取</button></td></tr></tbody></table></div><div class="hero-actions"><a class="secondary" :href="`/api/activities/${selected}/export`">导出成绩 CSV</a><a class="secondary" :href="`/api/activities/${selected}/records`">导出原始记录 JSON</a></div><p class="muted">导出含内部数据，仅供组织者存档。若实际可获奖人数不足，系统会阻止自动颁奖，不静默给零分者发奖或增发正式奖。</p></section>
      <section v-if="tab === 'audit'" class="panel"><div class="section-heading"><h3>关键操作记录</h3><button class="secondary" @click="showTab('audit')">刷新</button></div><div class="table-wrap"><table><thead><tr><th>时间</th><th>操作者</th><th>操作</th><th>明细</th></tr></thead><tbody><tr v-for="item in audit" :key="item.id"><td>{{ new Date(item.createdAt).toLocaleString() }}</td><td>{{ item.actor }}</td><td>{{ item.action }}</td><td class="audit-detail">{{ item.detail }}</td></tr></tbody></table></div></section>
      <footer class="site-footer">今晚的主角，是每一个人。<span>一起玩 · EVENT STUDIO</span></footer>
    </main>
  </div>
</template>
