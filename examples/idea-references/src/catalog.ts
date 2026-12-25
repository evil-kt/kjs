import { Book as Volume, Album, current } from "./Book.kt"

const book: Volume = current()
const { title } = book
const album = new Album("春日")
const preview: Pick<Volume, "title"> = book
const summary = { title: book.title }

export const label = [title, book["title"], preview.title, album.title, summary.title, book.code].join(" / ")
