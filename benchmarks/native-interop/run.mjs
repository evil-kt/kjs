// Use an existing app's installed Vue + Element Plus. jsdom can be supplied
// by a separate test-only npm project. Neither directory is modified.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { pathToFileURL } from "node:url"
import { compileProject } from "../../tool/compile.mjs"

const [appDir=".",domDir=appDir]=process.argv.slice(2)
const requireApp=createRequire(join(resolve(appDir),"package.json"))
const requireDom=createRequire(join(resolve(domDir),"package.json"))
const {JSDOM}=requireDom("jsdom")
const dom=new JSDOM('<!doctype html><html><body></body></html>',{pretendToBeVisual:true,url:"http://localhost/"})
const {window}=dom
for (const name of ["window","document","Element","HTMLElement","SVGElement","Node","MutationObserver","HTMLInputElement",
  "getComputedStyle","requestAnimationFrame","cancelAnimationFrame","navigator","Document","DOMRect","CustomEvent","Event","ShadowRoot"]) {
  Object.defineProperty(globalThis,name,{value:window[name],configurable:true})
}
window.ResizeObserver=globalThis.ResizeObserver=class { observe(){} unobserve(){} disconnect(){} }
const {createApp, h, ref, watchEffect, toRaw, nextTick, version}=requireApp("vue")
const {ElTable,ElTableColumn}=requireApp("element-plus")
console.log("Vue",version,"Element Plus",requireApp("element-plus/package.json").version)
const work=mkdtempSync(join(tmpdir(),"kjs-table-"))

const operations={
  field:a=>{a[0].title="edited"},
  append:a=>a.push({id:2,title:"added"}),
  replace:a=>{a[0]={id:3,title:"replaced"}},
  clear:a=>{a.length=0},
  refill:a=>a.push({id:4,title:"again"})
}

async function scenario(kt,proxy) {
  const fresh=()=>kt ? kt.rows() : [{id:1,title:"first"}]
  const rows=fresh()
  const value=ref(rows)
  const container=document.body.appendChild(document.createElement("div"))
  const app=createApp({render:()=>h(ElTable,{data:value.value,rowKey:"id"},{default:()=>[
    h(ElTableColumn,{prop:"title",label:"Title"})
  ]})})
  let notifications=0
  const stop=watchEffect(()=>{
    value.value.map(row=>row.title)
    notifications++
  },{flush:"sync"})
  const events=[]
  try {
    app.mount(container)
    const capture=async step=>{
      await nextTick()
      await nextTick()
      const cells=Array.from(container.querySelectorAll("tbody td .cell"),cell=>cell.textContent.trim())
      events.push({step,notifications,cells})
    }
    assert.ok(Array.isArray(value.value))
    assert.equal(toRaw(value.value),rows)
    await capture("mount")
    const list=proxy?value.value:rows
    for (const [name,operation] of Object.entries(operations)) {
      if (kt) kt.edit(list,name)
      else operation(list)
      await capture(name)
    }
    value.value=fresh()
    await capture("reassign")
    return events
  } finally { stop(); app.unmount(); container.remove() }
}

try {
  mkdirSync(join(work,"src"))
  copyFileSync(join(import.meta.dirname,"Rows.kt"),join(work,"src/Rows.kt"))
  writeFileSync(join(work,"package.json"),'{"name":"table","type":"module"}')
  writeFileSync(join(work,"kotlin.json"),'{"name":"table","platform":"kotlin"}')
  const {js}=await compileProject(work)
  const kt=await import(pathToFileURL(js))
  for (const proxy of [false,true]) {
    const baseline=await scenario(null,proxy)
    const actual=await scenario(kt,proxy)
    console.log(proxy?"proxy":"raw",JSON.stringify(actual))
    assert.deepEqual(actual,baseline)
    assert.deepEqual(actual.map(s=>s.cells),proxy?
      [["first"],["edited"],["edited","added"],["replaced","added"],[],["again"],["first"]]:
      Array.from({length:7},()=>["first"]))
  }
} finally { window.close(); rmSync(work,{recursive:true,force:true}) }
