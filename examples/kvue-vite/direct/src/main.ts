import { createApp } from "vue"
import { bookshelf } from "./App.kt"
import { pageTitle } from "./WindowTitle.kt"
import "./style.css"

document.title = pageTitle()
createApp(bookshelf()).mount("#app")

if (import.meta.hot) {
  import.meta.hot.accept("./WindowTitle.kt", next => {
    if (next) document.title = next.pageTitle()
  })
}
