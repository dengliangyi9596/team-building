<script setup lang="ts">
withDefaults(defineProps<{ name: string; size?: number }>(), { size: 20 });
const paths: Record<string, string[]> = {
  overview: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M3 14h7v7H3z', 'M14 14h7v7h-7z'],
  roster: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  content: ['M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3', 'M16 3l5 5-9 9-5 1 1-5z', 'M14 5l5 5'],
  prizes: ['M8 3h8v5a4 4 0 0 1-8 0z', 'M8 5H4v2a4 4 0 0 0 4 4', 'M16 5h4v2a4 4 0 0 1-4 4', 'M12 12v7', 'M8 21h8', 'M9 19h6'],
  audit: ['M21 12a9 9 0 1 1-3-6.7', 'M21 3v6h-6', 'M12 7v5l3 2'],
  arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
  chevron: ['M6 9l6 6 6-6'],
  external: ['M14 3h7v7', 'M10 14L21 3', 'M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5'],
  phone: ['M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2', 'M10 5h4', 'M11 18h2'],
  screen: ['M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2', 'M12 17v4', 'M8 21h8'],
  quiz: ['M5 3h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H9l-6 3V5a2 2 0 0 1 2-2', 'M9 8a3 3 0 0 1 6 0c0 2-3 2-3 4', 'M12 15h.01'],
  cards: ['M7 3l11 2a2 2 0 0 1 1.6 2.3l-2 12a2 2 0 0 1-2.3 1.6l-11-2a2 2 0 0 1-1.6-2.3l2-12A2 2 0 0 1 7 3', 'M11 8l3 4-4 3-2-4z'],
  check: ['M5 12l4 4L19 6'],
  live: ['M3 12h4l3-8 4 16 3-8h4'],
  logout: ['M9 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4', 'M9 12h12', 'M17 8l4 4-4 4'],
};
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="app-icon">
    <path v-for="(path, index) in paths[name] || paths.cards" :key="index" :d="path" />
  </svg>
</template>
