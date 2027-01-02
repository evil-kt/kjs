<script setup lang="kjs">
import com.IceCreamQAQ.KVUE.*
import npm.vue.capitalize as titleCase

data class Label(val title: String, val color: String)
val labels = listOf(Label("Red", "red"))
var filter by ref("")
</script>
<template>
  <input v-model="filter">
  <div v-for="(label, i) in labels.filter { it.title.contains(filter) }" :key="i">
    {{ titleCase(label.title) }} {{ label.color }}
  </div>
</template>
