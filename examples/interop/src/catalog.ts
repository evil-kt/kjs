import { Book as Item } from "virtual:kotlin"

export function create(title: string): Item {
    return new Item(title)
}

export function rename(book: Item, title: string): Item {
    book.title = title
    return book
}

export function first<T>(items: Iterable<T>): T {
    for (const item of items) return item
    throw new RangeError("Empty collection")
}
