import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { gzipSync } from "node:zlib"
import { build, createServer } from "vite"
import { developmentSession, projectAt } from "../tool/index.mjs"
import { kotlinJs } from "../tool/vite.mjs"
import { splitStdlib } from "../tool/stdlib.mjs"
import { stageShelf } from "./shelf-project.mjs"

const repo = resolve(import.meta.dirname,"..")
const read = p => readFileSync(p,"utf8")
const live = process.argv[2] === "--live"
const count = Number(process.argv[live ? 4 : 2] ?? 10)
assert.ok(Number.isSafeInteger(count) && count > 0 && count <= 60, "Choose 1..60 samples to stay within the 128-edit resident cycle")
const summary = values => {
  const sorted = [...values].sort((a,b)=>a-b)
  return {samples:values.length, median:(sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2,
    p90:sorted[Math.ceil(sorted.length*.9)-1], min:sorted[0], max:sorted.at(-1)}
}
const modes = process.argv.includes("--files") || (live && process.argv[3] === "file") ? ["shared","file"] : ["inline","shared"]
const tmp = realpathSync(mkdtempSync(join(tmpdir(),"kjs-shelf-")))
function prepare(mode) {
  assert.ok(modes.includes(mode))
  const root = join(tmp,mode)
  stageShelf(root,mode!=="inline",mode==="file")
  execFileSync("npm",["install","--no-fund","--no-audit","--ignore-scripts"],{cwd:root,stdio:"inherit"})
  const p = projectAt(root,{dev:true})
  assert.ok(p.hmr)
  const file = join(root,"src/ShelfHeader.kt")
  const cover = join(root,"src/BookCover.kt")
  return {mode,root,p,file,cover,header:read(file),original:read(cover)}
}
function edit(app, kind, i) {
  const onCover = kind === "cover"
  const path = onCover ? app.cover : app.file
  const expr = 'subtitle.split(" ").joinToString(" ") { capitalize(it) }'
  const code = onCover ? app.original.replace(expr, 'subtitle.uppercase() + " · '+i+'"') :
    app.header.replace('"私人阅读空间"', kind==="text" ? '"阅读空间 '+i+'"' : '"edition '+i+'".uppercase()')
  writeFileSync(path,code)
  return {member:onCover?"BookCover":"ShelfHeader",path}
}
function revision(js) {
  const index = js.lastIndexOf("export const __kjsRevision = ")
  assert.ok(index!==-1)
  return JSON.parse(js.slice(index+"export const __kjsRevision = ".length).trim().slice(0,-1))
}
function checkUpdate(before, next, member) {
  if (before instanceof Map) {
    assert.equal(before.size,next.size)
    const changed = [...before].filter(([file,state])=>next.get(file)!==state).map(([file])=>file)
    assert.deepEqual(changed,["kotlin_shelf/shelf/"+member+".mjs"])
    return
  }
  assert.equal(next.shared,before.shared)
  assert.deepEqual(Object.keys(before.components).filter(name=>before.components[name].hash!==next.components[name].hash),["shelf."+member])
}
function snapshot(app) {
  if (!app.p.perFile) return revision(read(app.p.js))
  const out=app.p.output
  return new Map(readdirSync(out,{recursive:true}).filter(n=>/\.(mjs|d\.mts)$/.test(n)).map(n=>{
    const {ino,mtimeNs}=statSync(join(out,n),{bigint:true})
    return [n,String(ino)+":"+mtimeNs]
  }))
}
function validate(app) {
  const {p,mode} = app
  if (p.perFile) {
    const files = snapshot(app)
    assert.ok(files.size>10)
    assert.ok(!files.has(splitStdlib))
    assert.match(read(join(p.output,"kotlin_shelf/shelf/ShelfHeader.mjs")),/@evil-kt\/stdlib\/per-file/)
    assert.doesNotMatch(read(p.js),/__kjsRevision/)
    assert.doesNotMatch(read(p.types),/KjsHmr|__kjs/)
    return files
  }
  const contents = read(join(p.output,splitStdlib))
  if (mode === "shared") assert.equal(contents,'export * from "@evil-kt/stdlib";\n')
  else assert.ok(contents.length > 10000)
  assert.doesNotMatch(read(p.types),/__kjs|class Pair|KtMutableMap|KtMutableList/)
  const v = revision(read(p.js))
  assert.equal(Object.keys(v.components).length,6)
  return v
}
const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function browser(app) {
  const port = Number(process.argv[5] ?? (app.mode==="shared" ? 5292 : 5291))
  const server = await createServer({root:app.root,plugins:[kotlinJs()],server:{host:"127.0.0.1",port,strictPort:true}})
  const terminal = createInterface({input:process.stdin,output:process.stdout})
  try {
    await server.listen()
    server.printUrls()
    let prev = validate(app)
    await terminal.question("Open the shelf, filter the list and leave an unsaved draft. Press Enter to start. ")
    const timings = []
    for (const kind of ["text","logic","cover"]) {
      const samples=[]
      for(let i=0;i<=count;i++) {
        await pause(180)
        const start=Date.now()
        const ack=new Promise((resolve,reject)=>{
          const handler = data=>{
            if (data.timestamp < start) return
            server.ws.off("kjs:applied",handler)
            clearTimeout(timer)
            resolve({mode:data.mode,ms:Date.now()-start,fromVite:Date.now()-data.timestamp})
          }
          const timer=setTimeout(()=>{server.ws.off("kjs:applied",handler);reject(Error("No Vue nextTick acknowledgment"))},20000)
          server.ws.on("kjs:applied",handler)
        })
        const {member}=edit(app,kind,i)
        const result=await ack
        assert.equal(result.mode,kind==="text"?"text":"incremental")
        const next=snapshot(app)
        checkUpdate(prev,next,member)
        prev=next
        console.log("ACK",app.mode,kind,i,JSON.stringify(result))
        if (i) samples.push(result.ms)
      }
      timings.push({mode:app.mode,kind,...summary(samples)})
    }
    console.table(timings)
    await terminal.question("Check the draft, filter and cover text. Press Enter to close. ")
  } finally { terminal.close(); await server.close() }
}
function sizes(chunks) {
  const buffers = chunks.map(c=>Buffer.from(c.code ?? c.source))
  return {bytes:buffers.reduce((n,b)=>n+b.length,0), gzip:buffers.reduce((n,b)=>n+gzipSync(b).length,0)}
}
async function production(app,reference) {
  const mode = reference ? "reference" : app.mode
  const runtime=app.p.tools.sharedStdlib
  const start=performance.now()
  const result=await build({
    root:app.root, logLevel:"error", plugins:[kotlinJs()],
    resolve:reference ? {alias:{[runtime.name]:reference}} : {},
    build:{write:false}
  })
  const chunks = result.output.filter(c=>c.type==="chunk")
  assert.ok(chunks.length)
  const ids=chunks.flatMap(c=>c.moduleIds)
  const runtimes=ids.filter(id=>id.endsWith("/@evil-kt/stdlib/dist/stdlib.mjs")||id===reference)
  assert.deepEqual(runtimes, runtime ? [reference??runtime.js] : [])
  for (const chunk of chunks) {
    assert.ok(!/virtual:kjs-api|__kjsRevision|__kjsComponents/.test(chunk.code),mode+" includes a development binding")
    // The unprocessed reference registers IrLinkageError itself, even
    // though no user code calls it. Check both real production bundles.
    if (!reference) assert.ok(!chunk.code.includes("IrLinkageError"),mode+" includes a linkage error")
    for (const id of [...chunk.imports,...chunk.dynamicImports]) assert.ok(chunks.some(c=>c.fileName===id))
  }
  const styles=sizes(result.output.filter(c=>c.fileName.endsWith(".css")))
  const js=sizes(chunks), total=sizes(result.output)
  const modules=chunks.flatMap(c=>Object.entries(c.modules))
  const length=filter=>modules.filter(([id])=>filter(id)).reduce((n,[,data])=>n+data.renderedLength,0)
  return {mode, js:js.bytes, gzip:js.gzip, css:styles.bytes, cssGzip:styles.gzip, total:total.bytes,totalGzip:total.gzip,
    modules:runtimes.length, stdlibRendered:length(id=>runtimes.includes(id)),
    appRendered:length(id=>id.endsWith("/.kjs/current/shelf.mjs")), buildMs:Math.round(performance.now()-start)}
}
async function compare(apps) {
  const [inline,shared]=apps
  assert.equal(inline.header,shared.header)
  assert.equal(inline.original,shared.original)
  const prod = []
  if (!process.argv.includes("--updates-only")) {
    for (const app of apps) prod.push(await production(app))
    // This reference is the exact unprocessed ESM used to make the installed
    // runtime. It is an input to this comparison only, never to the starter.
    if (!shared.p.perFile) {
      execFileSync(process.execPath,[join(repo,"packages/stdlib/pack.mjs"),tmp,"--reference"],{cwd:repo})
      prod.push(await production(shared,join(tmp,"reference.mjs")))
      assert.ok(prod[1].gzip < prod[2].gzip)
    }
    console.table(prod)
    assert.equal(new Set(prod.map(r=>r.css)).size,1)
  }
  const rows=[]
  try {
    for (const app of apps) {
      app.session=developmentSession(app.root)
      const cold=await app.session.build({})
      assert.equal(cold.stats.mode,"cold")
      assert.equal(cold.stats.fir,"prime")
      assert.equal(cold.stats.backend,"prime")
      app.prev=validate(app)
      app.types=read(app.p.types)
      console.log("prime",app.mode,cold.stats.total,"ms",cold.stats.sources,"sources",cold.stats.modules,"modules")
    }
    for (const kind of ["text","logic","cover"]) {
      for (let i=0;i<=count;i++) {
        // Exclude one warmup and alternate the order to reduce scheduling bias.
        for (const app of i%2 ? apps : [shared,inline]) {
          const start=performance.now()
          const {member}=edit(app,kind,i)
          const result=await app.session.build({})
          const elapsed=Math.round(performance.now()-start)
          const {stats}=result
          assert.equal(stats.mode,kind==="text"?"text":"incremental")
          if (kind!=="text") {
            assert.equal(stats.fir,"resident")
            assert.equal(stats.backend,"resident")
            assert.deepEqual(stats.files,[member+".kt"])
          }
          // Removing the cover's split() call can shrink the exports of the
          // compiler's local stdlib. The shared runtime entry must stay stable.
          const dependencies = result.changedModules.map(file=>basename(file))
          if (app.p.perFile) {
            assert.deepEqual(dependencies,[member+".mjs"])
            assert.deepEqual(result.update.changed,["shelf."+member])
            if (kind!=="text") assert.equal(stats.emitted,"kotlin_shelf/shelf/"+member+".mjs")
          } else if (app.mode==="shared") assert.deepEqual(dependencies,[])
          else assert.ok(dependencies.every(f=>f===splitStdlib))
          assert.equal(read(result.types),app.types)
          const next=snapshot(app)
          checkUpdate(app.prev,next,member)
          app.prev=next
          rows.push({mode:app.mode,kind,i,elapsed,front:stats.front,link:stats.link,dependencies})
        }
      }
    }
    for (const app of apps) {
      const last=read(app.p.js)
      writeFileSync(app.file,app.header.replace('"私人阅读空间"',"missingSymbol()"))
      await assert.rejects(app.session.build({}),/missingSymbol/)
      assert.equal(read(app.p.js),last)
      if (app.p.perFile) assert.deepEqual(snapshot(app),app.prev)
      edit(app,"logic",count+1)
      const restored=await app.session.build({})
      assert.deepEqual(restored.stats.files,["ShelfHeader.kt"])
      checkUpdate(app.prev,validate(app),"ShelfHeader")
    }
  } finally { for(const app of apps) await app.session?.close() }
  const timings=[]
  for(const kind of ["text","logic","cover"]) for (const mode of modes) {
    const group=rows.filter(r=>r.i && r.mode===mode && r.kind===kind)
    const stat=key=>summary(group.map(r=>r[key]))
    timings.push({mode,kind,...stat("elapsed"),frontend:stat("front").median,link:stat("link").median})
  }
  console.table(timings)
  if (process.env.KJS_SHELF_RESULTS)
    writeFileSync(process.env.KJS_SHELF_RESULTS,JSON.stringify({prod,timings,rows},null,2)+"\n")
}

try {
  if (live) await browser(prepare(process.argv[3] ?? "shared"))
  else await compare(modes.map(prepare))
} finally {
  rmSync(tmp,{recursive:true,force:true})
}
