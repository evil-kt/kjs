import type { Book } from "./Book.kt"

export type Summary = Pick<Book, "title">

export function summarize(book: Book): Summary {
  return book
}
