<script setup lang="ts">
import type { Book } from "./Book.kt"

const props = defineProps<{ book: Book }>()
const heading = props.book.title
</script>

<template>
  <article :aria-label="heading">{{ book.title }} · {{ book.pages }}</article>
</template>
