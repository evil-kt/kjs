export interface Book {
  readonly id: number
  title: string
  author?: string
}

export interface Author { name: string }
export interface Page<T> {
  readonly items: readonly T[]
  current: T
  next?: Page<T>
}
export type BookSummary = Pick<Book, "id" | "title">

export default class BookStore {
  constructor(private readonly books: readonly Book[]) {}

  find(id: number): Book {
    const book = this.books.find(item => item.id === id)
    if (!book) throw new Error("Unknown book")
    return book
  }

  rename(id: number, text: string): void {
    this.find(id).title = text
  }
}

export class Store<T extends object> {
  constructor(private value: T) {}
  static create<U extends object>(item: U): Store<U> { return new Store(item) }
  get<K extends keyof T>(key: K): T[K] { return this.value[key] }
}

export function same(value: any, expected: any): boolean { return value === expected }
export function through<T>(value: T | T[] | any): any { return value }
export function insert(books: Book[]) { books.push({ id: 4, title: "TS" }) }
