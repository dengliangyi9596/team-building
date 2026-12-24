<script setup lang="ts">
import AppIcon from './AppIcon.vue';
defineProps<{ compact?: boolean }>();
</script>

<template>
  <div class="game-artwork" :class="{ compact }" aria-hidden="true">
    <div class="art-orbit orbit-outer"></div><div class="art-orbit orbit-inner"></div>
    <span class="art-dot dot-one"></span><span class="art-dot dot-two"></span>
    <div class="art-card art-quiz"><span class="art-card-label">一起动脑</span><AppIcon name="quiz" :size="46" /><div class="art-answers"><span>A</span><span class="art-answer-selected">B ✓</span></div></div>
    <div class="art-card art-shake"><span class="art-card-label">一起释放</span><div class="art-phone"><AppIcon name="phone" :size="64" /><span>↗</span></div><strong>SHAKE IT.</strong><span class="art-card-caption">快乐，全力以赴。</span></div>
    <div class="art-card art-lucky"><span class="art-card-corner">A<br />♥</span><span class="art-heart">♥</span><span class="art-card-caption">好运，下一张见。</span></div>
    <span class="art-sticker"><AppIcon name="cards" :size="16" />GOOD TIMES AHEAD</span>
  </div>
</template>
