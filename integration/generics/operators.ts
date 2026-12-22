export function alias<T>(x: T): T { return x }
export function dictionary(): Record<string, string> { return { a: "Ada" } }
export function mixed(): { readonly name: string; count: number; [k: string]: unknown } {
  return { name: "Ada", count: 2 }
}
export function scores(): Readonly<Record<string, number>> { return { score: 9 } }
export function open<T>(x: T): Record<string, T> { return { item: x } }
export function index<T>(x: T): { [k: string]: T } { return { key: x } }
export function primitive(): { [k: string]: boolean } { return { ok: true } }
export function dispatch(): (name: "read" | "write", ...args: any[]) => string {
  return (...args) => args.join("/")
}
export function variadic(): (...args: string[]) => string { return (...args) => args.join("/") }
export function event(): (n: "ok") => number { return x => x.length }
export function sender<T>(item: T): (event: "done", ...rows: T[]) => T {
  return (_, ...r) => r[0] ?? item
}
export interface Counter<V> {
  (n: V): V
  readonly initial: V
  label: string
}
export function counter<T>(initial: T): Counter<T> {
  return Object.assign((n: T): T => n, { initial, label: "first" })
}
export function readInitial<T>(fn: Counter<T>): T { return fn.initial }
