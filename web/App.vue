<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, notification, post } from './api';
import Player from './pages/Player.vue';
import Admin from './pages/Admin.vue';
import Host from './pages/Host.vue';
import Screen from './pages/Screen.vue';
import AppIcon from './components/AppIcon.vue';
import GameArtwork from './components/GameArtwork.vue';
const parts = location.pathname.split('/').filter(Boolean), route = parts[0] ?? '';
const identifier = parts[1] ?? '';
const staff = ref<{ username: string; role: string } | null>(null), checked = ref(false), busy = ref(false);
const username = ref(''), password = ref('');
async function login() {
  busy.value = true;
  try { staff.value = await post('/login', { username: username.value, password: password.value }); password.value = ''; }
  catch {} finally { busy.value = false; }
}
async function logout() { try { await post('/logout'); staff.value = null; } catch {} }
onMounted(async () => {
  if (route === 'admin' || route === 'host') {
    try { staff.value = await api('/session'); } catch {}
  }
  checked.value = true;
});
</script>
<template>
  <div v-if="notification" class="toast" role="status">{{ notification }}</div>
  <Player v-if="route === 'join' && identifier" :code="identifier" />
  <Screen v-else-if="route === 'screen' && identifier" :activity-id="identifier" />
  <template v-else-if="route === 'admin' || route === 'host'">
    <template v-if="staff"><Host v-if="route === 'host' && identifier" :activity-id="identifier" :staff="staff" /><Admin v-else :staff="staff" @logout="logout" /></template>
    <main v-else-if="checked" class="login-shell">
      <section class="login-story">
        <a class="brand" href="/">一起玩<span>PLAY TOGETHER</span></a>
        <div class="login-story-content"><p class="eyebrow">SMALL GAMES, GREAT MEMORIES</p><h1>认真生活，<br /><em>尽兴玩耍。</em></h1><p>让每个人，都成为今晚的主角。</p><GameArtwork compact /></div>
        <span class="login-story-footer"><span class="status-dot"></span>欢乐答题 · 摇一摇冲刺 · 幸运翻牌</span>
      </section>
      <section class="login-side">
        <a class="login-back text-button" href="/"><span aria-hidden="true">←</span> 返回首页</a>
        <form class="login-form" @submit.prevent="login">
          <span class="form-emblem"><AppIcon name="cards" :size="26" /></span>
          <p class="eyebrow">YOUR EVENT, BEAUTIFULLY RUN</p><h2>欢迎回到工作台</h2><p class="muted">一切准备就绪，让快乐发生。</p>
          <label>账号<input v-model="username" autocomplete="username" required placeholder="管理员或主持人账号" /></label>
          <label>密码<input v-model="password" type="password" autocomplete="current-password" required placeholder="请输入密码" /></label>
          <button class="primary full" :disabled="busy">{{ busy ? '正在登录…' : '登录工作台' }}<AppIcon v-if="!busy" name="arrow" :size="18" /></button>
          <p class="muted login-help">首次使用请按 README 初始化账号。<br />使用组织者提供的账号登录，本系统没有默认密码。</p>
        </form>
        <span class="login-side-footer">一起玩 · EVENT STUDIO</span>
      </section>
    </main>
  </template>
  <main v-else class="landing-shell">
    <header class="brand-line landing-header"><a class="brand" href="/">一起玩<span>PLAY TOGETHER</span></a><span class="landing-nav-note">小小的游戏，大大的快乐。</span><a href="/admin" class="secondary">进入工作台<AppIcon name="external" :size="15" /></a></header>
    <section class="landing-hero">
      <div class="landing-copy">
        <span class="intro-label"><span class="status-dot"></span>快乐，即将全员上线</span>
        <h1>快乐的事，<br />要和大家<em>一起。</em></h1>
        <p>暂时放下工作，把这一刻留给彼此。<br />答题、摇动、翻牌，每个人都是主角。</p>
        <div class="landing-actions"><a href="/admin" class="primary">开启快乐现场<AppIcon name="arrow" :size="18" /></a><span>组织者 / 主持人入口</span></div>
        <div class="join-instruction"><AppIcon name="phone" :size="19" /><span>来参加？扫现场二维码，输入工号就能加入。</span></div>
      </div>
      <GameArtwork />
    </section>
    <section class="landing-games" aria-label="游戏介绍">
      <article><span class="game-tile-icon quiz-tint"><AppIcon name="quiz" :size="25" /></span><div><h2>欢乐答题</h2><p>默契与脑力，都在线。</p></div><span class="game-tile-tag">动动脑</span></article>
      <article><span class="game-tile-icon shake-tint"><AppIcon name="phone" :size="25" /></span><div><h2>摇一摇冲刺</h2><p>60 秒，释放你的快乐能量。</p></div><span class="game-tile-tag">动动手</span></article>
      <article><span class="game-tile-icon cards-tint"><AppIcon name="cards" :size="25" /></span><div><h2>幸运翻牌</h2><p>下一张，或许就是你的好运。</p></div><span class="game-tile-tag">碰好运</span></article>
    </section>
    <footer class="site-footer"><span>无需安装 App · 一次入场，全程参与</span><span>一起玩，让相聚更有意思。</span></footer>
  </main>
</template>
