export interface Book {
  readonly id: number
  readonly title: string
  readonly author: string
}

const books: Book[] = [
  { id: 1, title: "海风来信", author: "陆闻舟" },
  { id: 2, title: "林间图鉴", author: "沈青川" },
  { id: 3, title: "月球慢车", author: "余星野" },
]

export function findBook(id: number): Book {
  return books[id - 1]!
}
