<script setup lang="ts">
import type { Book } from "../catalog"

defineProps<{ book: Book, disabled?: boolean }>()
const emit = defineEmits<{ select: [book: Book] }>()
</script>

<template>
  <button class="book" :data-id="book.id" :disabled="disabled" @click="emit('select', book)">
    <span class="cover">
      <span class="serial">拾页文库　/　0{{ book.id }}</span>
      <strong>{{ book.title }}</strong>
      <span class="art" aria-hidden="true"></span>
      <span class="author">{{ book.author }}　著</span>
    </span>
    <span class="action">{{ disabled ? "正在阅读" : "选择这本书" }} <b>{{ disabled ? "✓" : "↗" }}</b></span>
  </button>
</template>
