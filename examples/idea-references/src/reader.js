import { current } from "virtual:kotlin"

const book = current()
const unrelated = { title: "title" }
export const message = book.title + unrelated.title
