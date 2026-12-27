import test from "node:test"
import assert from "node:assert/strict"
import { createInference } from "../tool/infer.mjs"
import { checkerCall } from "../tool/type-wire.mjs"
import { version, encodeTree, node } from "../tool/type-ir.mjs"

function snapshot(t, header) {
  const checker = createInference(header)
  t.after(() => checker.dispose())
  return checker
}

test("native results require the exported declaration and isolate mutable and readonly carriers", t => {
  const compiler = snapshot(t, "export {}")
  const row = node("record","",node("var","pages",node("int")))
  const carrier = (owner,mode) => node("externalType","Ref",node("module","vue"),
    node("origin",owner,node("v1","value",node(mode))))
  const writable = carrier("test.Cell","var"), locked = carrier("test.ReadCell","val")
  const check = (fn,carrier,arg=row) => checkerCall(compiler,{
    name:"bind",signature:"typeof import('vue')."+fn,carrier:{reference:carrier,readonlyKeys:carrier===locked},
    args:fn==="toRef"?[arg,node("text","pages")]:[arg],rows:[],types:[]
  })
  assert.deepEqual(check("toRef",writable),[...writable,node("int")])
  assert.deepEqual(check("toRef",locked),[...locked,node("int")])
  assert.deepEqual(check("toRefs",writable),node("record","",node("var","pages", [...writable,node("int")])))
  assert.deepEqual(check("toRefs",locked),node("record","",node("val","pages", [...locked,node("int")])))
  assert.deepEqual(check("reactive",writable,node("record","",node("var","value",node("int")))),
    node("record","",node("var","value",node("int"))))
})
function tags(tree, kind) {
  const [tag, , ...children] = tree
  return [...(tag === kind ? [tree] : []), ...children.flatMap(c => tags(c, kind))]
}
const binding = (plan, symbol) => plan.slice(3).find(n => n[1] === symbol)

test("native promise identity, callback this parameters and checker wire types",t=>{
  const checker=snapshot(t,`
    declare namespace Local { interface Promise<T> { readonly data:T } }
    export declare function next<T,R>(this:T, fn:(this:T)=>R|Promise<R>):Promise<Awaited<R>>
    export declare function needsReceiver(this:{id:number}):Promise<number>
    export declare function fromLike<T>(value:PromiseLike<T>): Promise<Awaited<T>>
    export declare function nested<T>(v:T): Promise<Awaited<T>>
    export declare function sameName(): Local.Promise<string>
    export declare function stream<T>(xs:AsyncIterable<T>):AsyncIterable<T>
  `)
  const plan=checker.plan()
  assert.deepEqual(tags(binding(plan,"next"),"required").map(p=>p[1]),["fn"])
  assert.equal(tags(binding(plan,"next"),"awaited").length,1)
  assert.equal(tags(binding(plan,"needsReceiver"),"unsupported")[0][1],"explicit this")
  assert.equal(tags(binding(plan,"sameName"),"promise").length,0)
  const p=node("promise","",node("string"))
  assert.deepEqual(checkerCall(checker,{name:"fromLike",args:[node("promiseLike","",node("string"))]}),p)
  assert.deepEqual(checkerCall(checker,{name:"nested",args:[node("promise","",p)]}),p)
  const stream=node("asyncIterable","",node("number"))
  assert.deepEqual(checkerCall(checker,{name:"stream",args:[stream]}),stream)
})

test("IR is a versioned graph, retains aliases and lowers mapped types by declaration", t => {
  const checker = snapshot(t, `
    interface Row {readonly id: number; title: string; note?: string}
    type MyPick<T, Keys extends keyof T> = { [K in Keys]: T[K] }
    export declare function query<K extends keyof Row>(keys: K[]): Pick<Row, K>[]
    export declare function rename<K extends keyof Row>(keys: K[]): MyPick<Row, K>[]
  `)
  const plan = checker.plan()
  assert.equal(plan[1], version)
  assert.equal(tags(plan, "map").length, 2)
  for (const [, variable, domain, remap, body, modifiers] of tags(plan, "map")) {
    assert.equal(domain[0], "param")
    assert.equal(remap[0], "missing")
    assert.deepEqual(body, node("index", "", node("param", "T"), node("param", variable)))
    assert.equal(modifiers[1], "==")
  }
  assert.equal(tags(plan, "val")[0][1], "id")
  assert.equal(tags(plan, "var?")[0][1], "note")
  for (const key of ["query", "rename"]) {
    assert.equal(tags(binding(plan, key), "fixed").length, 0)
    const refs = tags(binding(plan, key), "ref").map(t => t[1])
    assert.equal(refs.length, 3)
    assert.equal(new Set(refs).size, 2)
  }
  assert.equal(encodeTree(node("text", "abc\n🎨")), "text:0:6:abc\n🎨")
})

test("closed receivers use precomputed types and expand recursive members only when asked", t => {
  const checker = snapshot(t, `
    interface Detail { value: number; nested: { extra: number } }
    interface App { readonly name: string; readonly child: App; readonly detail: Detail; render(key: string): number }
    export declare function app(key: string): App
  `)
  const plan = checker.plan()
  const view = tags(binding(plan, "app"), "fixed")[0][2]
  const child = tags(view, "deferred")[0][1]
  assert.ok(binding(plan, view[1] + ".render"))
  assert.deepEqual(tags(view, "shape"), [node("shape", view[1])])
  assert.equal(checker.rows.get(child).fields, undefined)
  assert.deepEqual(tags(view, "val").map(p => p[1]), ["child", "detail", "name"])
  const expansion = checkerCall(checker, { op: "expand", name: child })
  assert.equal(expansion[1], child)
  const nested = tags(expansion, "deferred")[0][1]
  assert.equal(checker.rows.get(nested).fields, undefined)
  assert.deepEqual(checkerCall(checker, { op: "expand", name: child }), expansion)
})

test("checker-owned classes and deferred children are scoped to the emitting KLIB", () => {
  function ids(projectionModule) {
    const compiler = createInference(`
      interface Node { child: Node; meta: { n: number }; label(): string }
      export declare function get(): Node
    `, process.cwd(), { projectionModule })
    try {
      const fixed = tags(binding(compiler.plan(), "get"), "fixed")[0][2]
      return [fixed[1], tags(fixed, "deferred")[0][1]]
    } finally { compiler.dispose() }
  }
  const first = ids("a"), second = ids("b")
  assert.deepEqual(first, ids("a"))
  assert.notEqual(first[0], second[0])
  assert.notEqual(first[1], second[1])
})

test("unseen @JsSignature constants are validated as declarations and versioned independently", t => {
  const checker = snapshot(t, "")
  const one = checker.contractPlan("<T>(a:T): {item: T}")
  assert.equal(one, checker.contractPlan("<T>(a:T): {item: T}"))
  assert.notDeepEqual(one, checker.contractPlan("<T>(a:T): {readonly item: T}"))
  assert.match(checker.contractPlan("(a: Misspelled): string")[1], /TS2304/)
  assert.match(checker.contractPlan("(): string; const another = 0")[1], /Invalid @JsSignature/)
})

test("wide objects have outlines, member checks are isolated even for unsupported siblings", t => {
  const fields = Array.from({length:500}, (_, i) => "child" + i + ": {id:number}").join(";")
  const compiler = snapshot(t, "export declare function wide():{name:string; unexplained:string|number;" + fields + "}")
  const view = tags(binding(compiler.plan(), "wide"), "fixed")[0][2]
  assert.equal(tags(view, "pending").length, 502)
  const row = compiler.rows.get(view[1])
  assert.equal(row.details, undefined)
  const read = member => checkerCall(compiler, { op:"member", name: view[1], member })
  assert.deepEqual(read("name")[2], node("var", "name", node("string")))
  assert.equal(row.details.size, 1)
  const child = read("child469")
  assert.equal(tags(child, "deferred").length, 1)
  assert.deepEqual(read("child469"), child)
  assert.equal(row.details.size, 2)
})

test("a difficult sibling stays pending even in a small object", t => {
  const compiler = snapshot(t, "export declare function compact(): { ok: string; variant: number | string }")
  const view = tags(binding(compiler.plan(), "compact"), "fixed")[0][2]
  assert.deepEqual(view[2], node("var", "ok", node("string")))
  assert.equal(view[3][0], "pending")
  assert.throws(() => checkerCall(compiler, { op:"member", name:view[1], member:"variant" }), /Cannot project/)
})

test("TS6 getter and setter types are instantiated separately and readonly survives", t => {
  const checker = snapshot(t, `
    interface Box<T, U> { get value(): T; set value(v: U); readonly label: T }
    export declare function make(): Box<string, number>
  `)
  const type = checkerCall(checker, { name: "make", args: [] })
  assert.deepEqual(type.slice(2), [
    ["val", "label", ["string", ""]],
    ["var", "value", ["string", ""], ["number", ""]]
  ])
})

test("a mapped -readonly modifier wins over the source property declaration", t => {
  const checker = snapshot(t, `
    interface Fixed { readonly id: number }
    type Mutable<T> = { -readonly [K in keyof T]: T[K] }
    export declare function writable(): Mutable<Fixed>
    export declare function inherited(): Partial<Fixed>
  `)
  assert.deepEqual(checker.infer("writable", []).type[2], [["id", ["var", ["Double"]]]])
  assert.deepEqual(checker.infer("inherited", []).type[2], [["id", ["val?", ["Double"]]]])
})

test("local row metadata entering the checker remains data and preserves Int + optionality", t => {
  const checker = snapshot(t, "export declare function nested<T>(x: T): T")
  const fields = node("record", "", node("var", "rank", node("int")),
    node("val?", "town", node("string")), node("val", "active", node("boolean")))
  const type = checkerCall(checker, { name: "nested", args: [node("shape", "local")], rows: [["local", fields]] })
  assert.deepEqual(type.slice(2), [fields[4], fields[2], fields[3]])
  assert.throws(() => checkerCall(checker, { name: "nested", args: [node("string(); throw 0")] }), /Unsupported Kotlin argument/)
})

test("generic definitions retain symbol keys, accessors, inheritance and public aliases", t => {
  const checker = snapshot(t, `
    declare const key: unique symbol
    interface Source<T,W=T> {
      readonly [key]: true
      get value(): T
      set value(next: W)
    }
    export { Source as Box }
    export interface Child<T> extends Source<T> { readonly value: T }
    export declare function create<T>(x:T): Child<T>
    export declare function read<T>(v: Source<T,unknown>): T
    export declare function legacy(): Function
  `)
  const plan = checker.plan()
  const source = tags(plan,"definition").find(d=>d[1].endsWith(":Source"))
  assert.equal(source[4][1],"Box")
  assert.equal(tags(source,"brand").length,1)
  assert.deepEqual(tags(source,"var")[0],node("var","value",node("param","T"),node("param","W")))
  assert.ok(tags(plan,"extends").some(d=>d[2][1]===source[1]))
  const wrapper = node("application","Child",node("int"))
  assert.deepEqual(checkerCall(checker,{name:"read",args:[wrapper]}),node("int"))
  const fake = node("record","",node("var","value",node("int")))
  assert.match(checkerCall(checker,{name:"read",args:[fake]})[1],/TS2345/)
  const methods = tags(binding(plan,"legacy"),"remoteMethod")
  assert.ok(methods.some(m=>m[1]==="bind"))
  assert.ok(!methods.some(m=>m[1]==="toString"))
})

test("generic witnesses only accept public identifiers and structured type arguments", t => {
  const checker = snapshot(t, `
    export declare function make<T>(v:T): {readonly known:T; later:Promise<T>}
    export declare function id<T>(v:T):T
  `)
  const app = node("application","return:make",node("string"))
  const result = checkerCall(checker,{name:"id",args:[app]})
  assert.deepEqual(result[2],node("val","known",node("string")))
  for (const path of ["a[0]","return:bad-name","a.b.c","return:", "Bad()"]) {
    assert.throws(()=>checkerCall(checker,{name:"id",args:[node("application",path)]}),/Invalid TS type declaration/)
  }
})

test("closed declarations retain disjoint branches, optional fields, and only sound overload results", t => {
  const c = snapshot(t, `
    interface Options { title?: string; special?: "a"|"b"; callback?: (e: MouseEvent)=>void }
    export declare function choose(x:string|Node, options?: Options): string
    export declare function choose(x:boolean): string
    export declare function ambiguous(x: "hey"): boolean
    export declare function ambiguous(x: string): number
    export declare function nil(): Promise<number>
    export declare function nil<T>(cb:()=>T): Promise<T>
    export declare function selected<X=string>(): Record<string,X>
    export declare function unsafe(x: string): string | number
    export declare function maybe(): Options | undefined
  `)
  const plan=c.plan()
  const choose=binding(plan,"choose")
  assert.equal(tags(choose,"fixed")[0][1],"shared")
  assert.ok(tags(choose,"scalar").some(t=>t[1]==="string"))
  assert.ok(tags(choose,"reserved").some(t=>t[1]==="special"))
  assert.ok(!tags(binding(plan,"ambiguous"),"fixed").length)
  assert.equal(tags(binding(plan,"nil"),"fixed")[0][1],"zero")
  assert.equal(tags(binding(plan,"selected"),"fixed")[0][1],"defaults")
  assert.ok(tags(binding(plan,"maybe"),"fixed").some(t=>tags(t,"undefined").length))
  assert.equal(tags(binding(plan,"unsafe"),"projectionError").length,1)
})

test("indexed and callable objects retain read, write and invocation evidence", t => {
  const c=snapshot(t,`
    export declare function dict():Record<string,number>
    export declare function readOnly():Readonly<Record<string,number>>
    export declare function run<T>(value:T):{ (n:T):T; readonly initial:T }
    export declare function user(f:{(n:string):string; readonly initial:string}):string
    export declare function event(): (name:"go"|"stop",...args: unknown[])=>void
    export declare function optional(): (n:number, more?:boolean)=>string
  `)
  const call=(name,...args)=>checkerCall(c,{name,args})
  assert.deepEqual(tags(call("dict"),"operator").map(x=>x[1]),["get","set"])
  assert.deepEqual(tags(call("readOnly"),"operator").map(x=>x[1]),["get"])
  const fn=call("run",node("string"))
  assert.equal(tags(fn,"operator")[0][1],"invoke")
  assert.ok(tags(fn,"val").some(p=>p[1]==="initial"))
  assert.deepEqual(call("user",node("shape",fn[1])),node("string"))
  assert.match(call("user",node("function","",node("string"),node("string")))[1],/TS2345/)
  assert.equal(tags(call("event"),"variadic").length,1)
  assert.equal(tags(call("optional"),"optionalFunction")[0][1],"1")
})

test("indirect type arguments require a known source and bounded, validated slot",t=>{
  const c=snapshot(t,"export declare function id<T>(arg:T):T")
  const slot=(name,pos,n)=>node("slot",name,node("position",pos),node("arity",n),node("shape","unknown"))
  for (const arg of [slot("a.b.c",0,1),slot("Box",-1,1),slot("X()",0,1),slot("Box",0,0),slot("Box",12,20),slot("Box",0,1)])
    assert.throws(()=>checkerCall(c,{name:"id",args:[arg]}),/Invalid declaration slot/)
})
