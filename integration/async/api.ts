export interface Book {readonly id:number;title:string; author:{name:string}}
export type Request<T> = Promise<T>
export async function read(id:number):Promise<Book>{return {id,title:"Kotlin",author:{name:"Ada"}}}
export async function fail(x:string):Promise<string>{throw x}
export async function failError():Promise<string>{throw new Error("err")}
export function wrapped<T>(t:T):Promise<Awaited<T>> {return Promise.resolve(t)}
export function pass<T>(t: Promise<T>):Promise<T> {return t}
export async function tag<T>(t:T):Promise<{key:T}>{return {key:t}}
export const first = read(1)
export function maybe(flag:boolean): Promise<Book>|null {return flag?first:null}
export async function optional(flag:boolean): Promise<Book|null> {return flag?first:null}
export function like():PromiseLike<Book>{return first}
export function hostile():PromiseLike<Book> {
  return {then(resolve:any, reject:any) {
    resolve({id:3,title:"First",author:{name:"Ada"}})
    resolve({id:4,title:"Second"})
    reject("late")
  }} as unknown as PromiseLike<Book>
}
export function failNull():Promise<void> {return Promise.reject(null)}
export function failUndefined():Promise<void> {return Promise.reject(undefined)}
export function fromThenable<T>(p:PromiseLike<T>):Promise<T> {return Promise.resolve(p)}
export function delayed(id:number):Promise<string> {
  return new Promise(resolve=>{
    const starts = (globalThis as any).requests
    starts.push({id,resolve})
    if(starts.length===2) {
      starts[1].resolve("two")
      starts[0].resolve("one")
    }
  })
}
