import assert from "node:assert/strict"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { componentExports, componentModule, declarationLinks, factoryModule, fileModule } from "../tool/file-modules.mjs"
import { install, relocate, replace } from "../tool/file-hmr-client.mjs"
import { kotlinJs, memberRoots } from "../tool/vite.mjs"

const path = "kotlin_app/example/Header.mjs"
const runtime = {name:"@evil-kt/stdlib"}

test("type-only per-file imports respect local, generic and cross-file class names", t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-types-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,"Book.export.d.mts"),"export declare class Book { title: string }")
  const link=declarationLinks(root,null)
  const read="export declare function get(): Promise<Book>"
  const generic="export declare function echo<Book>(value: Book): Promise<Awaited<Book>>"
  assert.match(link("Shelf.export.mjs",read),/^import type \{ Book \} from "\.\/Book\.export\.mjs"/)
  assert.doesNotMatch(link("Shelf.export.mjs",generic),/import type/)
  assert.doesNotMatch(link("Shelf.export.mjs","type Book = string\n"+read),/import type/)
  writeFileSync(join(root,"Other.export.d.mts"),"export declare class Book {}")
  assert.throws(()=>declarationLinks(root,null)("Shelf.export.mjs",read),/Ambiguous Kotlin type Book/)
})

test("member HMR starts at known callers and lets Vite handle ambiguous importers",()=>{
  const mod=id=>({id,acceptedHmrDeps:new Set()})
  const source=mod("/Messages.mjs"), first=mod("/Headline.mjs"), second=mod("/Preview.mjs")
  source.importers=new Set([first,second])
  const graph={
    getModulesByFile:()=>new Set([source]),
    getModuleById:id=>[first,second].find(m=>m.id===id),
    invalidateModule:(file,seen,time,hmr)=>invalidations.push([file.id,time,hmr])
  }
  const invalidations=[]
  const impact={provider:source.id,include:[first.id],exclude:[second.id]}
  assert.deepEqual(memberRoots(graph,impact,42),{affected:[first],skipped:[second.id]})
  assert.deepEqual(invalidations,[[source.id,42,true]])
  second.acceptedHmrDeps.add(source)
  assert.equal(memberRoots(graph,impact,43),undefined)
  second.acceptedHmrDeps.clear()
  source.importers.add(mod("/user.ts"))
  assert.equal(memberRoots(graph,impact,44),undefined)
  assert.equal(memberRoots({...graph,getModulesByFile:()=>new Set([source,mod("/Messages.mjs?raw")])},impact,45),undefined)
  assert.equal(invalidations.length,1)
})
const input = `import {PairHash as Pair} from "../../kotlin-kotlin-stdlib/kotlin/Tuples.mjs";
import {kjsTextHash as lookup} from "../dev/kjs/hmr/KjsText.mjs";
import {other} from "./Helpers.mjs";
function Header() { return Pair() }
const label = lookup("example.Header@12","initial")
const untouched = other("example.Header@12","initial")
export { Header as HeaderHash };`

test("per-file standard library edges use the accessor entry and literal patches never stack",()=>{
  const templates = new Map(), names = new Set(["PairHash"])
  const cold = fileModule(path,input,{runtime,names,templates})
  assert.match(cold,/from "@evil-kt\/stdlib\/per-file"/)
  assert.match(cold,/from "\.\/Helpers\.mjs"/)
  const render=templates.get(path)
  assert.equal(render({}),cold)
  const one=render({"example.Header@12":"A"})
  const two=render({"example.Header@12":"B"})
  assert.match(one,/lookup\("example.Header@12","A"\)/)
  assert.match(two,/lookup\("example.Header@12","B"\)/)
  assert.match(two,/other\("example.Header@12","initial"\)/)
  assert.equal(render(),cold)
  assert.throws(()=>fileModule(path,input,{runtime,names:new Set()}),/Missing Kotlin\/JS runtime symbol PairHash/)
})

test("only the component class getter is replaced and its stable factory accepts the leaf",()=>{
  const code=componentModule(input,path,{scope:"scope",names:["example.Header"]})
  assert.match(code,/__kjsFileClass0 as HeaderHash/)
  assert.doesNotMatch(code,/import\.meta\.hot\.accept/)
  const factory= factoryModule("","kotlin_app/example/Generated.mjs",{implementation:path,name:"example.Header"})
  assert.match(factory,/import\.meta\.hot\.accept\("\.\/Header\.mjs", next/)
  assert.match(code,/import\.meta\.hot\.data\.kotlin/)
  assert.equal(componentModule(input,path,{scope:"scope",names:["example.Other"]}),undefined)
})

test("an existing factory follows repeated changes without registering or reloading siblings",async()=>{
  const actions=[]
  const registry=new Map()
  const hot={invalidate:reason=>actions.push(reason),send:()=>{}}
  const a="sample.Header",b="sample.Editor"
  const cell={names:[a],getters:[()=>0]}
  const files={[a]:"Header.kt",[b]:"Editor.kt"}
  const defs={[a]:{setup:()=>cell.getters[0]()},[b]:{setup:()=>{throw Error("editor reloaded")}}}
  const initial={__kjsComponents:()=>defs}
  const vue={
    createRecord(id,def){assert.ok(!registry.has(id));registry.set(id,def);return true},
    reload(id){actions.push(registry.get(id).setup())}
  }
  const scope="fixture"
  for (const version of [1,2]) {
    install(scope,initial,files,vue)
    replace(hot,cell,{scope,names:[a],changed:[a],getters:[()=>version]},()=>{})
    await Promise.resolve()
  }
  assert.deepEqual(actions,[1,2])
  assert.equal(registry.size,2)
})

test("simultaneous parent and child updates switch both classes before Vue mounts either",async()=>{
  const mounted=[], scope="parent-child", names=["demo.Parent","demo.Child"]
  const cells=names.map(name=>({names:[name],getters:[()=>0]}))
  const defs=Object.fromEntries(names.map(name=>[name,{setup(){}}]))
  install(scope,{__kjsComponents:()=>defs},Object.fromEntries(names.map(n=>[n,n+".kt"])),{
    createRecord:()=>true,reload:()=>mounted.push(cells.map(c=>c.getters[0]()))
  })
  for (const [i,name] of names.entries()) {
    replace({},cells[i],{scope,names:[name],changed:[name],getters:[()=>i+1]},()=>{},name)
  }
  await Promise.resolve()
  assert.deepEqual(mounted,[[1,2],[1,2]])
})

test("directory-only source moves update Vue metadata without a reload",()=>{
  const scope="moving",name="demo.Card",def={setup(){}}
  install(scope,{__kjsComponents:()=>({[name]:def})},{[name]:"src/Card.kt"},{
    createRecord:()=>true,reload:()=>assert.fail("a location change cannot remount the component")
  })
  const id=def.__hmrId
  relocate({scope,files:{[name]:"src/ui/Card.kt"}})
  assert.equal(def.__file,"src/ui/Card.kt")
  assert.equal(def.__hmrId,id)
})

test("source imports enforce environment ownership while leaving Vite asset queries alone",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-import-owner-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const env={platform:"browser",include:["src/**/*.kt"],exclude:["src/ignored/**"]}
  writeFileSync(join(root,"package.json"),'{"name":"sample","type":"module"}')
  writeFileSync(join(root,"kotlin.json"),JSON.stringify(["web","alternate"].map(name=>({...env,name,compilerOptions:{freeCompilerArgs:["-Xir-per-module"]}}))))
  function resolver(options) {
    const plugin=kotlinJs(options)
    plugin.configResolved({root,command:"serve"})
    return id=>plugin.resolveId.call({resolve:async path=>({id:join(root,path)})},id,join(root,"index.ts"))
  }
  const resolve=resolver()
  await assert.rejects(resolve("src/A.kt"),/Ambiguous Kotlin import.*web, alternate/)
  await assert.rejects(resolve("src/ignored/A.kt"),/outside the configured source sets/)
  await assert.rejects(resolve("virtual:kjs-source/Unknown.kt"),/outside the configured source sets: virtual:kjs-source\/Unknown\.kt/)
  await assert.rejects(resolver({env:"web"})("src/A.kt"),/require per-file ESM output in web/)
  assert.equal(await resolve("src/A.kt?raw"),undefined)
})

test("the public class re-export follows its component without accepting unrelated exports",()=>{
  const adapter="kotlin_app/example/Header.export.mjs"
  const code=`import { HeaderHash as Header } from "./Header.mjs"
var Header_0 = Header()
export { Header_0 as Header }
`
  const names=["example.Header"]
  const result=componentExports(code,adapter,path,names)
  assert.match(result,/import\.meta\.hot\.accept\("\.\/Header.mjs"/)
  let handler, invalidated=false
  const hot={accept(id,fn){assert.equal(id,"./Header.mjs");handler=fn},invalidate(){invalidated=true}}
  class First {}
  class Second {}
  const current=Function("hot","Header",result.replace(/^import .*$/m,"").replace(/^export .*$/m,"")
    .replaceAll("import.meta.hot","hot")+"\nreturn () => Header_0")(hot,()=>First)
  assert.equal(current(),First)
  handler({__kjsFile:{names,getters:[()=>Second]}})
  assert.equal(current(),Second)
  handler({__kjsFile:{names:["example.Changed"],getters:[()=>First]}})
  assert.ok(invalidated)
  assert.equal(current(),Second)
  for(const mixed of [code+"export { other }\n",code+"export function extra() {}\n",code.replace("var ","const ")])
    assert.equal(componentExports(mixed,adapter,path,names),mixed)
})
