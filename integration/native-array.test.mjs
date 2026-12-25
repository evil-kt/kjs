import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { extract } from "tar"
import { reactive, watchEffect, nextTick, toRaw } from "vue"
import { compileProject } from "../tool/compile.mjs"
import { libraryRuntime } from "../lib/packages.js"
import { nativeAbi } from "../lib/native-stdlib.js"

const shape = value => [value.length,value[0],value.at(-1)]

function checkMutations(kt) {
  const rows=kt.emptyRows(), held=kt.view(rows), model=[]
  const actions=["insert","set","remove","drop","batch","cursorAdd","removeValue","self",
    "clear","viewAdd","reverse","sort","cursorRemove","removeAll","indexOf","push"]
  let seed=28561
  function random(n) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    return Math.floor((seed/4294967296)*n)
  }
  for (let step=0;step<50000;step++) {
    let action=actions[random(actions.length)]
    if (model.length>80) action="clear"
    const occupied=["set","remove","cursorRemove"].includes(action)
    if (!model.length && occupied) action="insert"
    const i=random(model.length+(occupied && model.length ? 0 : 1))
    const count=random(model.length-i+1), value=random(25)-12
    let expected
    switch(action) {
      case "insert": case "viewAdd": model.splice(i,0,value); break
      case "set": expected=model[i]; model[i]=value; break
      case "remove": case "cursorRemove": expected=model.splice(i,1)[0]; break
      case "drop": model.splice(i,count); break
      case "batch": model.splice(i,0,value,value+1,value+2); break
      case "cursorAdd": model.splice(i,0,value); expected=value; break
      case "removeValue": {
        const pos=model.indexOf(value)
        if (pos>=0) model.splice(pos,1)
        expected=Number(pos>=0)
        break
      }
      case "self": model.splice(i,0,...model); break
      case "clear": model.length=0; break
      case "reverse": model.reverse(); break
      case "sort": model.sort((a,b)=>a-b); break
      case "removeAll":
        for (let j=model.length;j-->0;) if (model[j]===value || model[j]===value+1) model.splice(j,1)
        break
      case "indexOf": expected=model.indexOf(value); break
      case "push": assert.equal(held.push(value),model.push(value)); break
    }
    if (action!=="push") assert.equal(kt.mutate(rows,action,i,count,value),expected??model.length,action+" at "+step)
    assert.deepEqual([...held],model)
    kt.verifyRows(rows)
  }
  // Self-insertion must also work above the JS argument-spread limit.
  held.length=0
  for (let i=0;i<160000;i++) held.push(i)
  assert.equal(kt.mutate(rows,"self",80000,0,0),320000)
  assert.deepEqual([held[79999],held[80000],held[239999],held[240000]],[79999,0,159999,80000])
  assert.equal(kt.mutate(rows,"clear",0,0,0),0)
  assert.equal(held,rows)
  assert.equal(held.length,0)
}

async function observe(kt,proxy) {
  const original = kt ? kt.strings() : ["first"]
  const state = reactive({items:original})
  const updates = []
  const stop = watchEffect(()=>updates.push(shape(state.items)))
  const a = proxy ? state.items : original
  assert.equal(toRaw(state.items),original)
  if (kt) assert.equal(kt.append(a,"two"),true)
  else a.push("two")
  await nextTick()
  if (kt) assert.equal(kt.replace(a,"replace"),"first")
  else a[0] = "replace"
  await nextTick()
  if (kt) kt.clearRows(a)
  else a.length=0
  await nextTick()
  if (kt) kt.append(a,"final")
  else a.push("final")
  await nextTick()
  state.items = kt ? kt.strings() : ["first"]
  await nextTick()
  stop()
  return updates
}

test("Kotlin lists have native array identity and retain Kotlin semantics",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs array ")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const shared="@evil-kt/stdlib"
  const json=(file,v)=>writeFileSync(join(root,file),JSON.stringify(v))
  mkdirSync(join(root,"src"))
  copyFileSync(join(import.meta.dirname,"native/Arrays.kt"),join(root,"src/Arrays.kt"))
  json("package.json",{name:"native-array",dependencies:{[shared]:"2.5.0"}})
  execFileSync(process.execPath,[join(import.meta.dirname,"../packages/stdlib/pack.mjs"),root])
  const dir=join(root,"node_modules",shared)
  mkdirSync(dir,{recursive:true})
  await extract({file:join(root,"evil-kt-stdlib-2.5.0.tgz"),cwd:dir,strip:1})
  let previous
  for (const mode of ["inline","shared","files"]) await t.test(mode,async t=>{
    json("kotlin.json",{name:"arrays",platform:"kotlin",compilerPlugins:mode==="files"?["kjs"]:[],
      compilerOptions:{freeCompilerArgs:mode==="files"?["-Xir-per-file"]:[]},
      output:{type:"library",dir:"dist",stdlib:mode!=="inline"?shared:undefined}})
    const {js,klib}=await compileProject(root)
    assert.equal(libraryRuntime(klib).abi,nativeAbi)
    const m=await import(pathToFileURL(js).href+"?"+mode)
    m.contracts()
    assert.equal(m.increment(2147483647),-2147483648)
    assert.equal(m.emptyRows().length,0)
    const a=m.rows()
    if (mode==="files") assert.equal(a.constructor,previous)
    if (mode==="shared") previous=a.constructor
    assert.ok(a instanceof Array && Array.isArray(a))
    assert.equal(Object.getPrototypeOf(Object.getPrototypeOf(a)),Array.prototype)
    for (const check of ["isList","isMutable","isConcrete","isRandom"]) assert.ok(m[check](a),check)
    assert.equal(m.isArrayType(a),false)
    assert.equal(m.isArrayType([]),true)
    assert.equal(m.isList([]),false)
    assert.equal(m.generic(a),a)
    assert.equal(m.view(a),a)
    assert.ok(m.equivalent(a))
    assert.equal(a.includes(m.row()),false)
    assert.equal(a.indexOf(m.row()),-1)
    assert.deepEqual(Object.keys(a),["0"])
    for (const name of ["map","slice","filter","splice","indexOf","push","includes"])
      assert.equal(a[name],Array.prototype[name])
    for (const result of [a.map(x=>x),a.slice(),a.filter(Boolean),a.splice(0,0)])
      assert.equal(result.constructor,Array)
    const strings=m.strings()
    const view=m.view(strings)
    assert.equal(m.append(strings,"two"),true)
    m.clearRows(strings)
    assert.deepEqual([...view],[])
    m.append(strings,"again")
    assert.equal(view.push("js"),2)
    assert.equal(m.read(strings,1),"js")
    view.splice(0,1,"new")
    assert.equal(m.read(strings,0),"new")
    view.length=4
    delete view[0]
    assert.equal(m.size(strings),4)
    assert.equal(m.read(strings,0),undefined)
    assert.equal(m.read(strings,3),undefined)
    assert.throws(()=>m.frozen().push(4),TypeError)
    for (const proxy of [true,false]) assert.deepEqual(await observe(m,proxy),await observe(null,proxy))
    if (mode==="inline") {
      assert.match(readFileSync(js,"utf8"),/class ArrayList extends Array/)
      await t.test("50,000 mixed operations and large self-insertion",()=>checkMutations(m))
    }
  })
})
