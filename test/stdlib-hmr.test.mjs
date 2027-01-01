import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { developmentTypes } from "../tool/incremental.mjs"
import { sharedTypes, splitStdlib, verifyImports, verifyRuntimeGraph } from "../tool/stdlib.mjs"

const name = "@evil-kt/stdlib"

test("a resident link validates newly requested symbols in both app and dependency modules", t=>{
  const root = mkdtempSync(join(tmpdir(),"kjs-stdlib-ic-"))
  t.after(()=>rmSync(root,{force:true,recursive:true}))
  const runtime = {name,version:"2.5.0",js:join(root,"runtime.js")}
  // Read declarations only. Resolving a package must not execute it.
  writeFileSync(runtime.js,"throw Error('package executed'); const ok=1; export {ok}")
  const cache={}
  const input=(file,symbol)=>writeFileSync(join(root,file),'import {' + symbol + '} from "./' + splitStdlib + '"')
  input("app.mjs","ok")
  input("dependency.mjs","ok as alias")
  verifyImports(runtime,root,cache)
  for(const file of ["app.mjs","dependency.mjs"]) {
    input(file,"missing")
    assert.throws(()=>verifyImports(runtime,root,cache), /lacks Kotlin\/JS symbol missing/)
    assert.throws(()=>verifyImports(runtime,root,cache), /lacks Kotlin\/JS symbol missing/)
    input(file,"ok")
    verifyImports(runtime,root,cache)
  }
})

test("the layout stub does not retain unused dev helpers or erase real Pair signatures",()=>{
  const header = `export declare class Pair<A,B> {}
export declare interface KtMutableMap<K,V> {}
export declare function __kjsStdlibPairLayout(pair: Pair<string,number>): Pair<string,number>;
export declare function __kjsComponents(): any;
`
  const js = "//region block: exports\nexport { shelf };"
  const emit = source=>developmentTypes(sharedTypes({name},source,false),js)
  const simple = "export declare function shelf(): string;\n"
  assert.equal(emit(simple),simple)
  assert.equal(emit(header+simple).trim(),simple.trim())
  const typed = emit(header+"export declare function shelf(): Pair<string,number>;")
  assert.match(typed,/import type \{ Pair \} from "@evil-kt\/stdlib"/)
  assert.match(typed,/shelf\(\): Pair<string,number>/)
  assert.doesNotMatch(typed,/__kjs|class Pair/)
})

test("resident import checks cannot reuse names after replacing a runtime in place", t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-runtime-swap-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const js=join(root,"runtime.js"), runtime={js,name,version:"2.5.0"}
  const cache={}
  writeFileSync(join(root,"app.mjs"),'import {first} from "./'+splitStdlib+'"')
  writeFileSync(js,"var first; export {first}")
  verifyImports(runtime,root,cache)
  writeFileSync(js,"var other; export {other}")
  assert.throws(()=>verifyImports(runtime,root,cache),/lacks Kotlin\/JS symbol first/)
  writeFileSync(js,"var first; export {first}")
  verifyImports(runtime,root,cache)
})

test("KLIB consumers report nested duplicate or incompatible runtime identities",t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-runtime-graph-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,"node_modules")
  function install(path,manifest) {
    mkdirSync(path,{recursive:true})
    const file=join(path,"package.json")
    writeFileSync(file,JSON.stringify(manifest))
    return {...manifest,manifest:file}
  }
  const runtime=install(join(dir,name),{name,version:"2.5.0"})
  const lib=install(join(dir,"books"),{name:"books",version:"1.0.0",peerDependencies:{[name]:"2.5.0"}})
  verifyRuntimeGraph(runtime,[lib])
  for (const version of ["2.5.0","2.4.21"]) {
    install(join(dir,"books/node_modules",name),{name,version})
    assert.throws(()=>verifyRuntimeGraph(runtime,[lib]),e=>e.message.includes(version) &&
      /Shared runtime conflict.*books@1.0.0.*books[/\\]node_modules/.test(e.message))
  }
})

test("managed libraries must resolve the same physical standard library",t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-managed-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const owner="@evil-kt/stdlib"
  function install(dir) {
    const base=join(dir,"node_modules",owner)
    mkdirSync(base,{recursive:true})
    const manifest=join(base,"package.json")
    writeFileSync(manifest,JSON.stringify({name:owner,version:"0.0.1-2.5.0"}))
    const runtime={name:owner,version:"0.0.1-2.5.0"}
    return {...runtime,manifest,managed:true}
  }
  const runtime=install(root)
  const dir=join(root,"node_modules/books")
  mkdirSync(dir)
  const lib={name:"books",version:"1.0.0",manifest:join(dir,"package.json")}
  writeFileSync(lib.manifest,JSON.stringify({peerDependencies:{[owner]:"0.0.1-2.5.0"}}))
  verifyRuntimeGraph(runtime,[lib])
  install(dir)
  assert.throws(()=>verifyRuntimeGraph(runtime,[lib]),/Shared runtime conflict in books/)
})
