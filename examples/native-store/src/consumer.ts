import { edit } from "virtual:kotlin"

const book = edit({ id: 1, title: "kjs" })
book.title = "TypeScript"
// @ts-expect-error readonly property
book.id = 4
// @ts-expect-error title is required
edit({ id: 3 })
// @ts-expect-error absent field
book.email
