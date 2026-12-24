<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import AppIcon from './AppIcon.vue';

const props = defineProps<{
  modelValue: string;
  activities: { id: string; name: string; rehearsal: boolean | number }[];
  disabled?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const root = ref<HTMLElement>(), trigger = ref<HTMLButtonElement>(), list = ref<HTMLElement>();
const open = ref(false), activeIndex = ref(-1), opensUp = ref(false), maxHeight = ref(320);
const current = computed(() => props.activities.find(activity => activity.id === props.modelValue));
const unavailable = computed(() => props.disabled || props.activities.length === 0);
let search = '', lastTypedAt = 0;

function positionMenu() {
  if (!open.value || !trigger.value) return;
  const rect = trigger.value.getBoundingClientRect();
  const viewport = window.visualViewport;
  const viewportTop = viewport?.offsetTop ?? 0;
  const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
  const below = viewportBottom - rect.bottom - 12, above = rect.top - viewportTop - 12;
  opensUp.value = below < 240 && above > below;
  maxHeight.value = Math.max(44, Math.min(320, opensUp.value ? above : below));
}

async function revealActive() {
  await nextTick();
  const panel = list.value, option = panel?.children[activeIndex.value] as HTMLElement | undefined;
  if (!panel || !option) return;
  const panelRect = panel.getBoundingClientRect(), optionRect = option.getBoundingClientRect();
  if (optionRect.top < panelRect.top + 6) panel.scrollTop -= panelRect.top + 6 - optionRect.top;
  else if (optionRect.bottom > panelRect.bottom - 6) panel.scrollTop += optionRect.bottom - panelRect.bottom + 6;
}

function show(index = props.activities.findIndex(activity => activity.id === props.modelValue)) {
  if (unavailable.value) return;
  activeIndex.value = Math.max(0, index);
  open.value = true;
  positionMenu();
  void revealActive();
}

function close() {
  open.value = false;
  search = '';
}

function choose(index: number) {
  const activity = props.activities[index];
  if (!activity || unavailable.value) return;
  close();
  // Keep focus on the combobox; the next Tab continues through the page.
  trigger.value?.focus({ preventScroll: true });
  if (activity.id !== props.modelValue) emit('update:modelValue', activity.id);
}

function onKeydown(event: KeyboardEvent) {
  if (unavailable.value || event.isComposing || event.ctrlKey || event.metaKey) return;
  const count = props.activities.length;
  if (event.key === 'Escape') {
    if (open.value) { event.preventDefault(); event.stopPropagation(); close(); }
    return;
  }
  if (event.key === 'Tab') { close(); return; }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (open.value) choose(activeIndex.value); else show();
    return;
  }
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    if (event.key === 'Home') show(0);
    else if (event.key === 'End') show(count - 1);
    else if (!open.value) show();
    else {
      activeIndex.value = (activeIndex.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
      void revealActive();
    }
    return;
  }
  if (event.key.length !== 1 || event.altKey) return;
  const now = Date.now();
  search = now - lastTypedAt > 700 ? event.key : search + event.key;
  lastTypedAt = now;
  const query = [...search].every(character => character === search[0]) ? search[0] : search;
  const start = open.value ? activeIndex.value : props.activities.findIndex(activity => activity.id === props.modelValue);
  for (let offset = 1; offset <= count; offset++) {
    const index = (start + offset + count) % count;
    if (props.activities[index].name.toLocaleLowerCase().startsWith(query.toLocaleLowerCase())) {
      event.preventDefault();
      show(index);
      break;
    }
  }
}

function outsidePointer(event: PointerEvent) {
  if (event.target instanceof Node && !root.value?.contains(event.target)) close();
}
function onFocusout(event: FocusEvent) {
  if (!(event.relatedTarget instanceof Node) || !root.value?.contains(event.relatedTarget)) close();
}
function onScroll(event: Event) {
  if (event.target !== list.value) positionMenu();
}
watch(() => [props.modelValue, props.disabled, props.activities] as const, () => {
  if (unavailable.value) close();
  if (open.value) show();
});
onMounted(() => {
  document.addEventListener('pointerdown', outsidePointer);
  document.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', positionMenu);
  window.visualViewport?.addEventListener('resize', positionMenu);
});
onUnmounted(() => {
  document.removeEventListener('pointerdown', outsidePointer);
  document.removeEventListener('scroll', onScroll, true);
  window.removeEventListener('resize', positionMenu);
  window.visualViewport?.removeEventListener('resize', positionMenu);
});
</script>

<template>
  <div ref="root" class="activity-switcher" @focusout="onFocusout">
    <span id="current-activity-label" class="activity-select-label">当前活动</span>
    <div class="activity-select-control">
      <button
        id="current-activity"
        ref="trigger"
        class="activity-select-trigger"
        :class="{ 'is-open': open }"
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-labelledby="current-activity-label"
        :aria-expanded="open"
        :aria-controls="open ? 'current-activity-options' : undefined"
        :aria-activedescendant="open && activeIndex >= 0 ? `current-activity-option-${activeIndex}` : undefined"
        :disabled="unavailable"
        @click="open ? close() : show()"
        @keydown="onKeydown"
      >
        <span v-if="current" class="activity-select-kind" :class="{ 'is-formal': !current.rehearsal }">{{ current.rehearsal ? '演练' : '正式' }}</span>
        <span class="activity-select-value">{{ current?.name || (activities.length ? '请选择活动' : '请先创建活动') }}</span>
        <AppIcon name="chevron" :size="16" class="activity-select-chevron" />
      </button>
      <div
        v-if="open"
        id="current-activity-options"
        ref="list"
        role="listbox"
        aria-labelledby="current-activity-label"
        class="activity-select-menu"
        :class="{ 'opens-up': opensUp }"
        :style="{ maxHeight: `${maxHeight}px` }"
      >
        <div
          v-for="(activity, index) in activities"
          :id="`current-activity-option-${index}`"
          :key="activity.id"
          role="option"
          :aria-selected="activity.id === modelValue"
          class="activity-select-option"
          :class="{ 'is-active': index === activeIndex, 'is-selected': activity.id === modelValue }"
          @pointermove="activeIndex = index"
          @mousedown.prevent
          @click="choose(index)"
        >
          <span class="activity-select-kind" :class="{ 'is-formal': !activity.rehearsal }">{{ activity.rehearsal ? '演练' : '正式' }}</span>
          <span class="activity-select-option-name">{{ activity.name }}</span>
          <AppIcon v-if="activity.id === modelValue" name="check" :size="17" class="activity-select-check" />
          <span v-else class="activity-select-check-space" aria-hidden="true"></span>
        </div>
      </div>
    </div>
  </div>
</template>
