export interface Book {
  readonly id: number
  readonly title: string
  readonly author: { readonly name: string }
}

const titles = ["Kotlin", "JavaScript"]
export async function fetchBook(id: number): Promise<Book> {
  await Promise.resolve()
  const title = titles[id - 1]
  if (!title) throw new Error("Book not found")
  return { id, title, author: { name: "Ada" } }
}

type Handler = (book: Book) => void
const listeners = new Set<Handler>()

export function onBook(handler: Handler): void { listeners.add(handler) }
export function offBook(handler: Handler): void { listeners.delete(handler) }

// This host observes all returned promises even though it never uses their values.
export async function notify(book: Book): Promise<void> {
  await Promise.all([...listeners].map(handler => handler(book)))
}

export function mapBooks<R>(map: (book: Book) => R): R[] {
  return titles.map((title, i) => map({ id: i + 1, title, author: { name: "Ada" } }))
}
