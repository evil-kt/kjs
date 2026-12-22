// This module intentionally does not import Vue. The same generic rules must
// apply when a library has different names and uses different symbol keys.
const key: unique symbol = Symbol("cache")
export interface Cell<T, W = T> {
  readonly [key]: true
  get current(): T
  set current(input: W)
}
export interface Memo<T> extends Cell<T> {
  readonly current: T
  task: Promise<T>
}
type Reader<T> = (prior?: T) => T
type Output<T> = T extends Cell<infer R, unknown> ? R : T
type Listener<T> = (value: T, previous: T) => void
export function cell<T>(value: T): Cell<T> {
  return { [key]: true, get current() {return value}, set current(v:T) {value = v} }
}
export function memo<T>(fn: Reader<T>): Memo<T> {
  const current = fn()
  return { [key]: true, current, task: Promise.resolve(current) }
}
export function unwrap<T>(x: T): Output<T> {
  return ((typeof x === "object" && x !== null && key in x) ? (x as unknown as Cell<T>).current : x) as Output<T>
}
export function listen<T>(source: Cell<T> | Reader<T>, cb: Listener<T>): () => void {
  const current = typeof source === "function" ? source() : source.current
  cb(current, current)
  return () => {}
}
export function envelope<T>(value:T): { value:T; more: Promise<T> } {
  return {value, more: Promise.resolve(value)}
}
export function mixed<T>(item:T): { readonly item:T; mode: string | number } {
  return {item, mode:"init"}
}
export interface Panel<T> extends Cell<T> {
  readonly current: T
  readonly byKey: Record<string,T>
  format(value:T):string
}
export function panel<T>(current:T):Panel<T> {
  return { [key]: true, current, byKey:{default:current}, format(value) { return String(value) } }
}
