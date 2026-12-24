<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { WORKPLACE_QUIZ_PACK } from '../../src/shared/quiz-packs';
import { SCORE_PER_ANSWER } from '../../src/shared/types';

defineProps<{ disabled?: boolean }>();
const emit = defineEmits<{ close: []; apply: [] }>();
const dialog = ref<HTMLDialogElement>();
const showAnswers = ref(false);
onMounted(() => dialog.value?.showModal());
onBeforeUnmount(() => dialog.value?.close());

function backdropClick(event: MouseEvent) {
  if (event.target !== dialog.value) return;
  const rect = dialog.value.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
    emit('close');
  }
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="quiz-pack-preview"
      aria-labelledby="quiz-pack-title"
      aria-describedby="quiz-pack-description"
      @cancel.prevent="emit('close')"
      @click="backdropClick"
    >
      <header class="quiz-pack-header">
        <div><p class="eyebrow">PICTURE QUIZ COLLECTION</p><h2 id="quiz-pack-title">{{ WORKPLACE_QUIZ_PACK.title }} · 10 题</h2></div>
        <button type="button" class="secondary" autofocus @click="emit('close')">关闭预览</button>
      </header>
      <div class="quiz-pack-body">
        <p id="quiz-pack-description">{{ WORKPLACE_QUIZ_PACK.summary }}。全员输入、不设倒计时，首位答对得 {{ SCORE_PER_ANSWER }} 分并自动切题。</p>
        <p class="muted">热词与成语为原创线索插画；电影为场景线索图，非原片剧照；品牌图形取自品牌官方历史资料。预览仅供管理员选题，载入不会立即保存或修改历史比赛。</p>
        <label class="checkbox quiz-pack-answer-toggle"><input v-model="showAnswers" type="checkbox" />显示答案与别名（仅管理员预览）</label>
        <div class="quiz-pack-grid">
          <article v-for="(question, index) in WORKPLACE_QUIZ_PACK.questions" :key="question.image" class="quiz-pack-card">
            <div class="quiz-pack-card-heading"><span class="quiz-pack-number">{{ String(index + 1).padStart(2, '0') }}</span><span>{{ question.category }}</span><span class="quiz-pack-difficulty">{{ question.difficulty }}</span></div>
            <img :src="question.image" :alt="`第 ${index + 1} 题线索图`" loading="eager" decoding="async" />
            <h3>{{ question.prompt }}</h3>
            <div v-if="showAnswers" class="quiz-pack-answer"><strong>答案：{{ question.acceptedAnswers[0] }}</strong><p v-if="question.acceptedAnswers.length > 1">也接受：{{ question.acceptedAnswers.slice(1).join('、') }}</p><p>{{ question.explanation }}</p></div>
            <p class="muted quiz-pack-source">{{ question.sourceNote }}</p>
          </article>
        </div>
      </div>
      <footer class="quiz-pack-footer">
        <p class="muted">载入将替换当前编辑中的题库；点击“保存配置与内容”后才生效。</p>
        <div><button type="button" class="secondary" @click="emit('close')">暂不载入</button><button type="button" class="primary" :disabled="disabled" @click="emit('apply')">载入这 10 道题</button></div>
      </footer>
    </dialog>
  </Teleport>
</template>
