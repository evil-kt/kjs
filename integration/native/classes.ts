export interface Merged { readonly id:number }
export interface Merged { name:string }
export namespace Catalog {
  export const prefix = ">"
  export function load():Merged {return {id: 21, name: "title"}}
}
export class Parent {
   protected brand = "parent"
   private secret = 4
   constructor(public readonly id:number, public title:string) {}
   label(value:number):number
   label(value:string):string
   label(value:number|string) { return value }
}
export namespace Parent {
    export function origin() {return "parent"}
}
export class Child extends Parent { extra = "extra" }
export class Other { constructor(public readonly id:number, public title:string) {} }
export class Shadow { private secret = 5; protected brand = "parent";constructor(public readonly id:number, public title:string) {} }
export interface Dual {
    (name:string):string
    new (id:number):Parent
    tag:string
}
function dual(this:unknown, arg:string | number):Parent | string {
    return new.target ? new Parent(Number(arg),"constructed") : "call:"+arg
}
export const hybrid = Object.assign(dual,{tag:"dual"}) as Dual

export interface Box<T extends object, Write = T> {
  get value(): T
  set value(v: Write)
}
export interface Default<T = string> { item: T }
export interface Deep<T> { value: T; next: Deep<T[]> }
export const object = { title: "item", meta:{ rank: 2 } }
export const status = { short: "ok" }
export default function format(n: number): string { return String(n) }

import { Store } from "./store.js"
import type { Book, Page } from "./store.js"
export class Mapper<T> {
    constructor(public readonly value: T) {}
    map<U>(f: (item: T) => U): U { return f(this.value) }
    static build<U>(f: () => U): Mapper<U> { return new Mapper(f()) }
}
export function make(): Store<Book> { return new Store<Book>({id:42,title:"ok"}) }
export function pages(): Page<Book> {
    const current={id:1,title:"yes"}
    return {current,items:[current]}
}
export class WithInvoke {
    constructor(public prefix: string) {}
    invoke(value: string) { return this.prefix+value }
}
export class Names {
    constructor(public value: string) {}
    append(...parts: string[]): string { return this.value + parts.join("") }
}

export type Labels<T> = readonly T[]
export type Access<T> = (item: T) => string
export type Nullable<T> = T | null
export type Task = { id: string; format(value: string): string }
export type Tags = readonly string[]
export function processTags(): Tags { return ["a","b"] }

export const saved: Store<Book> = make()
export const stores: readonly Store<Book>[] = [make()]
export const maybe: Store<Book> | null = make()
export const labels: readonly string[] = ["tags"]
export class BookBox extends Mapper<Book> { tag = "book" }
export const accessor = {
    get current(): string { return "current" },
    set current(value:number) { void(value) }
}
export class Service {
    static get title(): string { return "title" }
    static set title(value: number) { void(value) }
}
