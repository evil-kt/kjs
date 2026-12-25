export interface Book {
  readonly id: number
  title: string
}

export type Catalog<T> = Map<string, T>
export const featured: ReadonlySet<string> = new Set(["kotlin"])
export const archive = new Map<string, Book>([["js", { id: 2, title: "JavaScript" }]])

export function books(): Catalog<Book> {
  return new Map([["kt", { id: 1, title: "Kotlin" }]])
}

export function byShelf(): ReadonlyMap<string, ReadonlySet<string>> {
  return new Map([["languages", featured]])
}

export function requireBook<K, V>(index: ReadonlyMap<K, V>, key: K): V {
  if (!index.has(key)) throw new Error("Unknown key")
  return index.get(key)!
}

export function addToShelf(counts: Map<string, number>, labels: Set<string>): void {
  if (!(counts instanceof Map && labels instanceof Set)) throw new Error("Expected native collections")
  counts.set("js", 90)
  labels.add("javascript")
}

