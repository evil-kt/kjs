import assert from "node:assert/strict"
import test from "node:test"
import {mkdtempSync,rmSync,writeFileSync} from "node:fs"
import {join} from "node:path"
import {tmpdir} from "node:os"
import {changedFunctions,scriptRoots} from "../tool/script-hmr.mjs"

const base=`export function heading(s:string) { return shared(s) }
export function cover(s:string) { return s }
function shared(s:string) { return s.trim() }`
const changed=base.replace("s.trim()","s.toUpperCase()")

test("a TS body edit follows local helper dependencies and refuses runtime state or API edits",()=>{
  const select=(before,after)=>changedFunctions("file.ts",before,after)
  assert.deepEqual(select(base,changed),new Set(["heading"]))
  const both=s=>s.replace("{ return s }","{ return heading(s) }")
  assert.deepEqual(select(both(base),both(changed)),new Set(["heading","cover"]))
  assert.equal(select(base,changed.replace("s:string","s:number")),undefined)
  assert.equal(select(base.replace("return s }","return heading }"),changed.replace("return s }","return heading }")),undefined)
  for (const prefix of ["let index=0;",'import "./init";','export * from "./other";',"class State {}","eval('')"]) {
    assert.equal(select(prefix+base,prefix+changed),undefined)
  }
})

test("script HMR only narrows an unambiguous graph of named imports",t=>{
  const output=mkdtempSync(join(tmpdir(),"script-hmr-"))
  t.after(()=>rmSync(output,{recursive:true,force:true}))
  const mod=(id,deps=[])=>({file:id,id,importers:new Set(),importedModules:new Set(deps),acceptedHmrDeps:new Set()})
  const source=mod(join(output,"source.ts")), forward=mod(join(output,"forward.ts"),[source])
  const publicApi=mod(join(output,"public.ts"),[forward])
  const header=mod(join(output,"Header.mjs"),[publicApi]), card=mod(join(output,"Card.mjs"),[publicApi])
  writeFileSync(header.id,'import { name as label } from "virtual:kjs-api"')
  writeFileSync(card.id,'import { cover } from "virtual:kjs-api"')
  source.importers.add(forward)
  forward.importers.add(publicApi)
  publicApi.importers=new Set([header,card])
  const before=new Map([[source.id,base],[forward.id,'export { heading as name, cover } from "./source"'],
    [publicApi.id,'export * from "./forward"']])
  for (const [id,text] of before) writeFileSync(id,text)
  const invalid=[]
  const graph={getModulesByFile:()=>new Set([1]),invalidateModule:m=>invalid.push(m)}
  writeFileSync(source.id,changed)
  const roots=()=>scriptRoots(graph,source,before,{output,api:publicApi.id},{},42)
  assert.deepEqual(roots(),[header])
  assert.deepEqual(invalid,[source])
  forward.importers.add(source)
  assert.equal(roots(),undefined)
  forward.importers.delete(source)
  forward.acceptedHmrDeps.add(source)
  assert.equal(roots(),undefined)
  forward.acceptedHmrDeps.clear()
  const foreign=mod("/app.js",[source])
  source.importers.add(foreign)
  assert.equal(roots(),undefined)
  source.importers.delete(foreign)
  writeFileSync(card.id,'import {cover} from "virtual:kjs-api"; const escaped=cover')
  assert.equal(roots(),undefined)
  writeFileSync(card.id,'import * as all from "virtual:kjs-api"')
  assert.equal(roots(),undefined)
  assert.deepEqual(invalid,[source])
})
