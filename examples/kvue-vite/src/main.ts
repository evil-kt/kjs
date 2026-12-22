import { createApp } from "vue"
import { bookshelf } from "virtual:kotlin"
import "./style.css"

createApp(bookshelf()).mount("#app")
