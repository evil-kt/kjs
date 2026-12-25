/// <reference types="vite/client" />
import { createApp } from "vue"
import { bookshelf } from "./App.kt"
import "./style.css"

createApp(bookshelf()).mount("#app")
