import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { developmentTypes } from "../tool/incremental.mjs"
import { sharedTypes, splitStdlib, verifyImports } from "../tool/stdlib.mjs"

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
