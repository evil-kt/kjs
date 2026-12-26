import { defineConfig } from "vite"
import { kotlinJs } from "@evil-kt/kjs/vite"

export default defineConfig({
  plugins: [kotlinJs()],
  define: {
    __VUE_OPTIONS_API__: true,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
  },
})
