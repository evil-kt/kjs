import { percentage } from "virtual:kotlin"

interface Book {
  key: string
  title: string
  subtitle: string
  author: string
  pages: number
  initial: number
}

const books: Book[] = [
  { key: "sea", title: "海风来信", subtitle: "Letters from the sea", author: "陆闻舟", pages: 256, initial: 144 },
  { key: "type", title: "造物的秩序", subtitle: "Order of things", author: "周明澈", pages: 320, initial: 72 },
  { key: "moon", title: "月球慢车", subtitle: "Lunar express", author: "余星野", pages: 208, initial: 0 },
  { key: "leaf", title: "林间图鉴", subtitle: "Notes on leaves", author: "沈青川", pages: 184, initial: 184 },
  { key: "sun", title: "橘子黄昏", subtitle: "Tangerine dusk", author: "林知夏", pages: 228, initial: 0 },
  { key: "city", title: "城市的背面", subtitle: "Behind the city", author: "江怀远", pages: 296, initial: 213 },
]

export function select<K extends keyof Book, R>(keys: K[], map: (book: Pick<Book, K>) => R): R[] {
  return books.map(book => map(Object.fromEntries(keys.map(k => [k, book[k]])) as Pick<Book, K>))
}

export function findBook(key: string): Book {
  const book = books.find(b => b.key === key)
  if (!book) throw new Error("Unknown book " + key)
  return book
}

export function reading(key: string): { current(): number; save(page: number): void; progress(page: number): string } {
  const book = findBook(key)
  const storageKey = "shiyue:page:" + key
  return {
    current() {
      const raw = localStorage.getItem(storageKey)
      const p = raw === null ? book.initial : Number(raw)
      return Number.isInteger(p) && p >= 0 && p <= book.pages ? p : book.initial
    },
    save(page) { localStorage.setItem(storageKey, String(page)) },
    // This import resolves against the freshly emitted Kotlin .d.mts.
    progress(page) { return percentage(page, book.pages).toString() + "%" },
  }
}
