import type { Album, Book } from "./Book.kt"

export function albumView(album: Album): Pick<Album, "title"> { return album }
export function bookView(book: Book): Pick<Book, "title"> { return book }

export function forward<T>(value: T): T { return value }
