import { defineConfig } from "vite"
import vue from "@vitejs/plugin-vue"
import { kotlinJs } from "kjs/vite"

export default defineConfig({ plugins:[kotlinJs(),vue()] })
