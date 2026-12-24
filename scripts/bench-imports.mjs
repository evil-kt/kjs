import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { createInterface } from "node:readline/promises"
import { setTimeout as pause } from "node:timers/promises"
import { createServer } from "vite"
import { stageShelf } from "./shelf-project.mjs"
import { shelfAbiEdits } from "./shelf-abi.mjs"
import { memberEdits, treeShelf } from "./shelf-tree.mjs"

const args = process.argv.slice(2).filter(arg=>!arg.startsWith("--"))
const count = Number(args[0] ?? 8), port = Number(args[1] ?? 5294)
const abi = process.argv.includes("--abi")
const tree = process.argv.includes("--tree")
const members = process.argv.includes("--members")
const baseline = process.argv.includes("--baseline")
const cross = process.argv.includes("--cross")
assert.ok(Number.isSafeInteger(count) && count > 0 && count <= (abi ? 24 : cross || tree || members ? 30 : 40))
const root = realpathSync(mkdtempSync(join(tmpdir(),"kjs-imports-")))
const out = join(root,".kjs/dev")
const names = ["HeaderTitle","Labels","WindowTitle"]
const read = path => readFileSync(path,"utf8")
const snapshot = () => new Map(readdirSync(out,{recursive:true}).filter(n=>/\.(mjs|d\.mts|d\.kt\.ts)$/.test(n)).map(n=>{
  const {ino,mtimeNs} = statSync(join(out,n),{bigint:true})
  return [n,ino+":"+mtimeNs]
}))

// Observe the actual Vite client after every boundary has accepted its update.
// No extra HMR boundary, subscriptions or state are needed in the application.
const probe = {
  name:"kjs:bench-observer",
  transform(code,id) {
    if (members && id.startsWith(out+"/") && /\/(BookCover|ShelfHeader)\.mjs$/.test(id)) {
      const component=basename(id,".mjs")
      return {map:null,code:code+`\nif (globalThis.__benchCounts) globalThis.__benchCounts.${component}.evaluated++\n`}
    }
    if (id!==join(root,"src/main.ts")) return
    if (members) code=code.replace("createApp(bookshelf()).mount",`
function recordHook(vm,hook) {
  const type = vm.$.type.__hmrId?.split(".").at(-1)
  const record = globalThis.__benchCounts?.[type]
  if (record) record[hook]++
}
createApp(bookshelf()).mixin({
  mounted() {recordHook(this,"mounted")},
  unmounted() {recordHook(this,"unmounted")},
  updated() {recordHook(this,"updated")}
}).mount`)
    return {map:null,code:code+`
import { nextTick as afterRender } from "vue"
if (import.meta.hot) {
  const instance = crypto.randomUUID()
  let before
  if (${members}) import.meta.hot.on("vite:beforeUpdate",()=>{
    const empty=()=>({evaluated:0,mounted:0,unmounted:0,updated:0})
    globalThis.__benchCounts = {BookCover:empty(),ShelfHeader:empty()}
    before = [document.querySelector(".mast"),document.querySelector(".card.sea .cover")]
  })
  import.meta.hot.on("vite:afterUpdate",async ({updates}) => {
    await afterRender()
    const draft = document.querySelector(".edit input")
    import.meta.hot.send("bench:applied",{
      instance, timestamp:updates[0].timestamp,
      counts:globalThis.__benchCounts,
      sameNodes:before && [before[0]===document.querySelector(".mast"),before[1]===document.querySelector(".card.sea .cover")],
      boundaries:updates.map(u=>[u.path,u.acceptedPath]),
      title:document.title, header:document.querySelector(".caption")?.textContent,
      cover:document.querySelector(".cover span")?.textContent,
      search:document.querySelector('input[type="search"]')?.value,
      filter:document.querySelector(".tab.selected")?.textContent,
      progress:document.querySelector(".card.sea .progress span")?.textContent,
      author:document.querySelector(".card.sea .author")?.textContent,
      draft:draft?.value, focus:draft===document.activeElement,
    })
  })
}`}
  }
}
let server, terminal
async function observe(path,next) {
  await pause(180)
  const ack = new Promise((resolve,reject)=>{
    const handler = data => {
      if (data.timestamp < start) return
      clearTimeout(timer)
      server.ws.off("bench:applied",handler)
      resolve(data)
    }
    const timer = setTimeout(()=>{server.ws.off("bench:applied",handler); reject(Error("No browser acknowledgment"))},20000)
    server.ws.on("bench:applied",handler)
  })
  const start = Date.now()
  if (typeof next==="function") next()
  else writeFileSync(path,next)
  const data = await ack
  const end = Date.now()
  console.log("ACK",basename(path),end-start,JSON.stringify(data))
  return {start,end,data}
}
try {
  stageShelf(root,true,true,true)
  const treeEdits = (tree || members) && treeShelf(root)
  if (baseline) {
    const config=join(root,"vite.config.ts")
    writeFileSync(config,read(config).replace("kotlinJs()","kotlinJs({memberHmr:false})"))
  }
  execFileSync("npm",["install","--no-fund","--no-audit","--ignore-scripts"],{cwd:root,stdio:"inherit"})
  server = await createServer({root,plugins:[probe],server:{host:"127.0.0.1",port,strictPort:true}})
  await server.listen()
  server.printUrls()
  terminal = createInterface({input:process.stdin,output:process.stdout})
  let before=snapshot(),instance
  const rows=[members ? "mode,edit,iteration,warmup,file_to_ack_ms,vite_to_ack_ms,worker_ms,compiled,outputs,accepted,header_evals,header_mounts,header_unmounts,header_updates,header_same_node,cover_evals,cover_mounts,cover_unmounts,cover_updates,cover_same_node" :
    tree ? "edit,iteration,warmup,file_to_ack_ms,vite_to_ack_ms,worker_ms,frontend_ms,link_ms,compiled,outputs,removed,accepted" :
    abi ? "edit,source,iteration,warmup,file_to_ack_ms,vite_to_ack_ms,worker_ms,frontend_ms,link_ms,compiled,outputs,accepted" :
    "source,iteration,warmup,file_to_ack_ms,vite_to_ack_ms,output,accepted,via"]
  await terminal.question("选择在读，搜索海风，在记录进度中输入 197 并保持焦点。按回车开始。")
  if (members) {
    const plugin=server.config.plugins.find(p=>p.name==="kjs:kotlin-js")
    const names=["ShelfHeader","BookCover"]
    for (const {kind,i,source,title,cover} of memberEdits(count)) {
      const {start,end,data}=await observe(join(root,"src/Presentation.kt"),source)
      const stats=await plugin.api.lastBuildStats()
      assert.equal(stats.fir,"resident")
      assert.equal(stats.backend,"resident")
      const compiled=stats.files.sort()
      const expected=kind==="signature"?["HeaderTitle.kt","Presentation.kt"]:["Presentation.kt"]
      assert.deepEqual(compiled,expected)
      const after=snapshot()
      const changed=[...after].filter(([f,v])=>before.get(f)!==v).map(([f])=>basename(f)).sort()
      assert.deepEqual(changed,expected.map(n=>n.replace(".kt",".mjs")))
      before=after
      instance ??= data.instance
      assert.equal(data.instance,instance)
      assert.equal(data.search,"海风")
      assert.match(data.filter,/^在读/)
      assert.equal(data.draft,"197")
      assert.equal(data.focus,true)
      assert.equal(data.header,title)
      assert.equal(data.cover,cover)
      const accepted=data.boundaries.map(b=>basename(b[1])).sort()
      const active=baseline || kind==="shared" ? names : [kind==="cover"?"BookCover":"ShelfHeader"]
      assert.deepEqual(accepted,active.map(n=>n+".mjs").sort())
      if (active.length===1) {
        assert.deepEqual(stats.member.roots.map(p=>basename(p)),[kind==="cover"?"BookCover.mjs":"HeaderTitle.mjs"])
        assert.deepEqual(stats.member.skipped.map(p=>basename(p)),[kind==="cover"?"HeaderTitle.mjs":"BookCover.mjs"])
      }
      const counts=[]
      for (const [index,name] of names.entries()) {
        const {evaluated,mounted,unmounted,updated}=data.counts[name]
        const n=Number(active.includes(name))
        assert.equal(evaluated,n,name+" evaluations")
        assert.equal(mounted,n,name+" mounts")
        assert.equal(unmounted,n,name+" unmounts")
        if (!n) assert.equal(updated,0,name+" updates")
        assert.equal(data.sameNodes[index],!n,name+" DOM identity")
        counts.push(evaluated,mounted,unmounted,updated,+data.sameNodes[index])
      }
      rows.push([baseline?"module":"member",kind,i,+(i===0),end-start,end-data.timestamp,stats.total,
        compiled.join("|"),changed.join("|"),accepted.join("|"),...counts].join(","))
    }
  } else if (tree) {
    const plugin=server.config.plugins.find(p=>p.name==="kjs:kotlin-js")
    const names=list=>list.map(p=>basename(p)).sort()
    const js=list=>list.map(n=>n+".mjs").sort()
    for (const edit of treeEdits(count)) {
      const {kind,i}=edit
      const {start,end,data}=await observe(kind,edit.apply)
      const stats=await plugin.api.lastBuildStats()
      assert.equal(stats.mode,"incremental")
      assert.equal(stats.fir,"resident")
      assert.equal(stats.backend,"resident")
      const compiled=stats.files.sort()
      assert.deepEqual(compiled,edit.files.map(f=>f+".kt").sort())
      instance ??= data.instance
      assert.equal(data.instance,instance)
      assert.equal(data.search,"海风")
      assert.match(data.filter,/^在读/)
      assert.equal(data.draft,"197")
      assert.equal(data.focus,true)
      assert.equal(data.header,edit.title)
      assert.equal(data.cover,"Letters From The Sea")
      const after=snapshot()
      const changed=names([...after].filter(([f,v])=>before.get(f)!==v).map(([f])=>f))
      const removed=names([...before.keys()].filter(f=>!after.has(f)))
      assert.deepEqual(changed,js(edit.written))
      assert.deepEqual(removed,js(edit.removed))
      before=after
      const accepted=names(data.boundaries.map(b=>b[1]))
      assert.deepEqual(accepted,js(edit.boundaries))
      rows.push([kind,i,+(i===0),end-start,end-data.timestamp,stats.total,stats.front,stats.link,
        compiled.join("|"),changed.join("|"),removed.join("|"),accepted.join("|")].join(","))
    }
  } else if (abi) {
    const plugin=server.config.plugins.find(p=>p.name==="kjs:kotlin-js")
    const times=new Map()
    for (const edit of shelfAbiEdits(count,true)) {
      const {kind,i,member}=edit
      const {start,end,data}=await observe(join(root,"src/"+member+".kt"),edit.code)
      const stats=await plugin.api.lastBuildStats()
      assert.equal(stats.mode,"incremental")
      assert.equal(stats.fir,"resident")
      assert.equal(stats.backend,"resident")
      const compiled=stats.files.sort()
      assert.deepEqual(compiled,edit.files.map(f=>f+".kt").sort())
      instance ??= data.instance
      assert.equal(data.instance,instance)
      assert.equal(data.search,"海风")
      assert.match(data.filter,/^在读/)
      assert.equal(data.draft,"197")
      assert.equal(data.focus,true)
      const after=snapshot()
      assert.equal(before.size,after.size)
      const changed=[...after].filter(([f,v])=>before.get(f)!==v).map(([f])=>f).sort()
      const outputs=edit.outputs.map(f=>"kotlin_shelf/shelf/"+f+".mjs")
      if (edit.window) {
        assert.equal(data.title,edit.window)
        const types="kotlin_shelf/shelf/WindowTitle.export.d.mts"
        assert.ok(read(join(out,types)).includes(i%2?"rank?: string":"rank?: number"))
        outputs.push(types)
      }
      assert.deepEqual(changed,outputs.sort())
      before=after
      const accepted=data.boundaries.map(b=>basename(b[1])).sort()
      assert.deepEqual(accepted,edit.boundaries.map(f=>f+".mjs").sort())
      assert.equal(data.header,edit.title)
      assert.equal(data.cover,edit.cover)
      rows.push([kind,member+".kt",i,+(i===0),end-start,end-data.timestamp,stats.total,stats.front,stats.link,
        compiled.join("|"),changed.map(f=>basename(f)).join("|"),accepted.join("|")].join(","))
      if (!times.has(kind)) times.set(kind,[])
      if (i) times.get(kind).push(end-start)
    }
    for (const [kind,samples] of times) {
      samples.sort((a,b)=>a-b)
      console.log(kind,"median",(samples[Math.floor(count/2)]+samples[Math.floor((count-1)/2)])/2,"ms",samples)
    }
  } else for (const member of names) {
    const path = join(root,"src/"+member+".kt"), original = read(path)
    const samples = []
    for (let i=0;i<=count;i++) {
      const next = member==="HeaderTitle" ? original.replace('"私人阅读空间"','"edition '+i+'".uppercase()') :
        member==="Labels" ? original.replace("text.trim()",`text.trim() + " · ${i}"`) :
        original.replace("我的书架",String(i))
      const {start,end,data} = await observe(path,next)
      instance ??= data.instance
      assert.equal(instance,data.instance)
      assert.equal(data.search,"海风")
      assert.match(data.filter,/^在读/)
      assert.equal(data.draft,"197")
      assert.equal(data.focus,true)
      const after=snapshot(), changed=[...after].filter(([f,v])=>before.get(f)!==v).map(([f])=>f)
      assert.equal(after.size,before.size)
      assert.deepEqual(changed,["kotlin_shelf/shelf/"+member+".mjs"])
      before=after
      const accepted=data.boundaries.map(b=>basename(b[1])).sort()
      const via=data.boundaries.map(b=>basename(b[0])).sort()
      const expected=member==="HeaderTitle"?["ShelfHeader.mjs"]:member==="Labels"?["BookCover.mjs","ShelfHeader.mjs"]:["WindowTitle.export.mjs"]
      assert.deepEqual(accepted,expected)
      assert.deepEqual(via,member==="WindowTitle"?["main.ts"]:expected.map(f=>f.replace(".mjs","KVueGenerated.mjs")))
      const suffix=member==="HeaderTitle"?"":" · "+(member==="Labels"?i:count)
      assert.equal(data.header,"EDITION "+(member==="HeaderTitle"?i:count)+suffix)
      assert.equal(data.cover,"Letters From The Sea"+suffix)
      if (member==="WindowTitle") assert.equal(data.title,"拾页 · "+i)
      rows.push([member+".kt",i,+(i===0),end-start,end-data.timestamp,changed[0],accepted.join("|"),via.join("|")].join(","))
      if (i) samples.push(end-start)
    }
    samples.sort((a,b)=>a-b)
    console.log(member,"median",(samples[Math.floor(count/2)]+samples[Math.floor((count-1)/2)])/2,"ms",samples)
  }
  if (cross && !abi && !tree) {
    await terminal.question("检查草稿、页头、封面与浏览器标题。按回车测试会重载书架根组件的进度计算和 TS 目录更新。")
    for (const file of ["Progress.kt","catalog.ts"]) {
      const path=join(root,"src",file), original=read(path), kt=file.endsWith(".kt")
      const samples=[]
      for (let i=0;i<=count;i++) {
        const multiplier=80+(kt ? i : count)
        const next=kt ? original.replace("* 100","* "+multiplier) : original.replace("陆闻舟","陆闻舟 (TS "+i+")")
        const {start,end,data}=await observe(path,next)
        assert.equal(data.instance,instance)
        const accepted=data.boundaries.map(b=>basename(b[1])).sort()
        const via=data.boundaries.map(b=>basename(b[0])).sort()
        assert.deepEqual(accepted,["BookCard.mjs","Shelf.mjs"])
        assert.deepEqual(via,["BookCardKVueGenerated.mjs","ShelfKVueGenerated.mjs"])
        const after=snapshot()
        assert.equal(after.size,before.size)
        const changed=[...after].filter(([f,v])=>before.get(f)!==v).map(([f])=>f)
        assert.deepEqual(changed,kt?["kotlin_shelf/shelf/Progress.mjs"]:[])
        before=after
        assert.equal(data.progress,"144 / 256 页 · "+Math.floor(144/256*multiplier)+"%")
        if (!kt) assert.equal(data.author,"陆闻舟 (TS "+i+")")
        rows.push([file,i,+(i===0),end-start,end-data.timestamp,changed[0],accepted.join("|"),via.join("|")].join(","))
        if (i) samples.push(end-start)
      }
      samples.sort((a,b)=>a-b)
      console.log(file,"median",(samples[Math.floor(count/2)]+samples[Math.floor((count-1)/2)])/2,"ms",samples)
    }
  }
  if (process.env.KJS_SHELF_RESULTS) writeFileSync(process.env.KJS_SHELF_RESULTS,rows.join("\n")+"\n")
  await terminal.question("检查书架，按回车退出。")
} finally {
  terminal?.close()
  await server?.close()
  rmSync(root,{recursive:true,force:true})
}
