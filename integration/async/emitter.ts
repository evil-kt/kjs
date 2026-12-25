type Handler = (value: string) => void
export function on(f: Handler): void { (globalThis as any).record(f) }
export function checked(f:(value:string)=>boolean):boolean { return f("book") }
export function invoke<R>(f:(value:string)=>R):R { return f("title") }
export function asyncOnly(f:(value:string)=>Promise<string>):Promise<string> { return f("title") }
export function both(f:(value:string)=>string|Promise<string>):string|Promise<string>{return f("title")}
export function list<R>(fn:(key:string)=>R): R[]{return ['a','b'].map(fn)}
export function echo<T>(x:T):Promise<Awaited<T>> {return Promise.resolve(x)}
export function strictVoid(f:(value:string)=> Promise<void>|void) { return 1 }
export function literal(f:(value:string)=>undefined) { return f("x") }
export function choose(f:(s:string)=>string|Promise<string>):Promise<string>{return Promise.resolve(f("ok"))}
export function mapAny<T>(f:(key:string)=>T|Promise<T>):Promise<Awaited<T>>{return Promise.resolve(f("choice"))}
export function anything(f:(value:string)=>any){return 1}
export function unknownHandler(f:(value:string)=>unknown){return 1}
export function results<K>(f:(value:{data:{title:string}})=>K): K[] {return [f({data:{title:"nested"}})]}
export function effects<K>(first:(s:string)=>K,second:(s:{id:number})=>void):K {
 second({id:42});return first("result")
}
export function numeric(f:(value:string)=>number) {return f("ok")}
export function reject(value:string):Promise<string> {return Promise.reject(new Error(value))}
export function promiseCallback(f:(value:string)=>Promise<string>) {return f("promise")}
export function observer(f:(value:string)=>void) {
  const result = f("observed")
  Promise.resolve(result).catch(reason=>(globalThis as any).caught.push(reason.message))
}
export function inlineEvent(f:(value:string)=>void) { (globalThis as any).inlineResult=f("inline") }
export function ignore(f:(value:string)=>void) { f("ignored") }
export function canWait(f:(value:string)=>void|Promise<void>) {return Promise.resolve(f("ok"))}
