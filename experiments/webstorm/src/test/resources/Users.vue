<template>
  <h2>成员 📚</h2>
  <input v-model="query">
  <button v-for="user in users.filter { it.name.contains(query, true) }"
          :key="user.id" :title="user.nickname" @click="choose(user)">
    {{ user.name }}
  </button>
  <p>{{ selected ?: "尚未选择" }}</p>
</template>

<script setup lang="kotlin">
import com.IceCreamQAQ.KVUE.*

data class User(val id: Int, val name: String, val nickname: String)
val users = listOf(User(1, "Ada Lovelace", "ada"))
var query by ref("")
var selected by ref<String?>(null)
fun choose(user: User) {
    selected = user.name
}
</script>
