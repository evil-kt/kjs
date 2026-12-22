interface DB { books: Book; notes: { id: number; body: string } }
interface Book { readonly id: number; title: string; author: string }
export declare function identity<T>(value: T): T
export declare function wrap<T>(x: T): { value: T }
export declare function get<T, K extends keyof T>(obj: T, k: K): T[K]
export declare function selected<T, K extends keyof T>(obj: T, keys: K[]): Pick<T, K>
export declare function at<T extends keyof DB, K extends keyof DB[T]>(table: T, keys: K[]): Pick<DB[T], K>[]
export declare function select<K extends keyof Book, R>(columns: K[], fn: (book: Pick<Book, K>) => R): R[]
export declare function choose<T>(value: T, label?: string): T
export declare function add(base: number, ...terms: number[]): number
export declare function overloaded(x: string): number
export declare function overloaded(x: number): string
export declare function keys<K extends string>(key: K): Record<`on${Capitalize<K>}` | `off${Capitalize<K>}`, boolean>
export declare function branch<T extends string | number>(value: T): T extends number ? { num: T } : { text: T }
export declare function omit<T>(value: T): Omit<T, "name">
export declare function locked<T>(value: T): Readonly<T>
export declare function unlock<T>(value: T): { -readonly [Key in keyof T]: T[Key] }
export declare function partial<T>(value: T): Partial<T>
export declare function required<T>(value: T): Required<T>
export declare function defined<T>(value: T): NonNullable<T>
type Callback = (...values: any[]) => any
export declare function result<T extends Callback>(fn: T): ReturnType<T>
export declare function first<T extends Callback>(fn: T): Parameters<T>[0]
export declare function element<T>(values: T): T extends readonly (infer V)[] ? V : T
export declare function strings<T>(value: T): Pick<T, Extract<keyof T, string>>
export declare function withoutRank<T>(value: T): Pick<T, Exclude<keyof T, "rank">>
export declare function combine<T>(value: T): T & { extra: boolean }
export declare function undef(value: undefined): boolean
export declare function optional(value?: number): string
export declare function nullValue(value: null): null
export declare function show(): { x: string | null; y: string | undefined; z?: string }
export declare function both<T>(a:T, b:T): T
export declare function sameKeys<T>(value: T): keyof T extends keyof number ? string : boolean

// Declaration defaults, hidden identity and separate read/write slots.
declare const brand: unique symbol
export interface Branded<T = string, S = T> {
  readonly [brand]: true
  get item(): T
  set item(value: S)
}
export interface Derived<T> extends Branded<T> { readonly item: T }
export declare function branded<T>(v:T):Branded<T>
export declare function derived<T>(v:T):Derived<T>
export declare function extract<T>(v:Branded<T,unknown> | T):T
export declare function takesDefault(v:Branded):string
export declare function defaultBranch<T>(v:T):T extends Branded ? number : string
export declare function readSlot<T>(v:T):T extends Branded<infer V,unknown> ? V : T
export declare function observer<T>(v:Branded<T,any> | (()=>T), fn:(a:T,b:T)=>void):boolean
export declare function options<T extends Readonly<boolean> = false>(v:{flush?:"sync"|"post",immediate?:T}):T extends true ? number : boolean

// General declaration facts. These exercise the same rules without a Vue namespace.
interface HiddenBag { name?: string; hook?: (node: Node) => void; [k:string]:unknown }
export declare function optionalBag(x:HiddenBag):string
export declare function before(x:string | HTMLElement):string
export declare function same(x:string, y?:string | Node):number
export declare function same(x:HTMLElement, y?:Promise<number>):number
export declare function same<T extends Node>(x:T):number
export declare function changed(x:"label"): string
export declare function changed(x:string): number
export declare function parameterless():number
export declare function parameterless<T>(this:T, value:boolean):string
export declare function finite<R extends Record<string, number>>(r:R): R
export declare function listener<T=Error>(fn:(error:T)=>boolean | void):void
export declare function named<T extends (event:Event)=>any>(fn:T & { cache?: Record<string,T> }):T
type Mirror<T,M extends keyof T> = Readonly<T> & {[K in M]-?:string}
export declare function mirror<T,M extends keyof T>(value:Mirror<T,M>):T
export declare function fromReadonly<T>(input: Readonly<T>): T
export declare function outputOnly<T extends string>(): { value:T }
export declare function indexed<T>(x:T): Record<string,T>
export declare function declaredIndex<T>(x:T): {readonly [name:string]:T}
export declare function nameSet<T>(v:T): (name:"a"|"b", ...args:T[])=>T
export interface FnObject<T> { (x:T):T; readonly initial:T }
export declare function funObject<T>(seed:T):FnObject<T>
export declare function valueOfFunction<T>(v:FnObject<T>):T
export type ItemPair<T> = Branded<T> & [ItemPair<T>,Record<string,boolean>]
export declare function pairValue<T>(x:T):ItemPair<T>
