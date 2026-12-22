export function echo<T>(value: T): T { return value }
export function read<T, K extends keyof T>(target: T, key: K): T[K] { return target[key] }

export function pick<T, K extends keyof T>(target: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map(key => [key, target[key]])) as Pick<T, K>
}
export function freeze<T extends object>(target: T): Readonly<T> {
  return Object.freeze(target)
}
export function label<K extends string>(key: K): Record<`on${Capitalize<K>}`, boolean> {
  return { ["on" + key.slice(0, 1).toUpperCase() + key.slice(1)]: true } as Record<`on${Capitalize<K>}`, boolean>
}
export function sum(base: number, ...items: number[]): number {
  return items.reduce((a, b) => a + b, base)
}
export interface Person {
  name: string
  address: { town: string; zip?: string }
}
export function describe(person: Person, suffix = "!"): string {
  return person.name + " in " + person.address.town + suffix
}
interface Book { id: number; name: string; email: string }
export function select<K extends keyof Book, R>(keys: K[], render: (book: Pick<Book, K>) => R): R {
  const item = { id: 42, name: "Ada", email: "ada@example.org" }
  return render(pick(item, keys))
}

// The app can be used without recursively materialising its entire object graph.
export interface App {
  readonly name: string
  readonly child: App
  greet(...words: string[]): string
}
export function app(): App {
  return { name: "demo", get child() { return this }, greet(...words) { return this.name + " " + words.join(" ") } }
}

type Entry = { readonly kind: "person"; name: string; age: number }
  | { readonly kind: "team"; name: string; size: number }
export function entries(): Entry[] {
  return [{ kind: "person", name: "Ada", age: 22 }, { kind: "team", name: "Acme", size: 8 }]
}
export function matchEntry<T extends Entry, K extends T["kind"]>(value: T, kind: K): Extract<T, { kind: K }> | undefined {
  return (value.kind === kind ? value : undefined) as Extract<T, {kind: K}> | undefined
}

export function labels(): Record<string, string> { return { title: "Books" } }
