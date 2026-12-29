<script setup lang="ts">
import type { Book } from "./Book.kt"
import { summarize } from "./summary"

const props = defineProps<{ book: Book }>()
const summary = summarize(props.book)
</script>

<template>
  <div>{{ summary.title }}</div>
</template>
