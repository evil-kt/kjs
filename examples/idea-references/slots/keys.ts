import type { Book, Album } from "./Book.kt"

type Column<T, K extends keyof T> = T[K]
export type Title = Column<Book, "title">
export type Visible = Book["title" | "pages"]

function get<T, K extends keyof T>(row: T, key: K) { return row[key] }

export function labels(volume: Book, album: Album) {
  const key: keyof Book = "title"
  const text = get(volume, "title")
  const song = get(album, "title")
  const unrelated = "title"
  return [volume[key], text, song, unrelated]
}
