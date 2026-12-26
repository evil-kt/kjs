// Run an installed CLI in a disposable copy of the real shelf. The browser
// observer reports after Vue nextTick without adding an HMR accept boundary.
import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {cpSync,mkdtempSync,readFileSync,writeFileSync,rmSync,realpathSync,readdirSync,statSync} from "node:fs"
import {tmpdir} from "node:os"
import {join,resolve,basename} from "node:path"
import {pathToFileURL} from "node:url"
import {gzipSync} from "node:zlib"
import {setTimeout as pause} from "node:timers/promises"
import {parseArgs} from "node:util"

const {values}=parseArgs({options:{
  archive:{type:"string"},config:{type:"string"},direct:{type:"boolean"},
  output:{type:"string"},legacy:{type:"boolean"}
}})
const playwright=process.env.KJS_PLAYWRIGHT
const {chromium}=await import(playwright ? pathToFileURL(resolve(playwright)).href : "playwright-core")
const repo=resolve(import.meta.dirname,"../..")
const version=JSON.parse(readFileSync(join(repo,"package.json"))).version
const archive=resolve(values.archive??join(repo,"release/npm/evil-kt-kjs-"+version+".tgz"))
const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-browser-shelf-")))
const src=join(repo,"examples/kvue-vite")
const read=f=>readFileSync(f,"utf8"),json=f=>JSON.parse(read(f))
const output=data=>values.output && writeFileSync(values.output,JSON.stringify(data,null,2)+"\n")
const report={archive:basename(archive),direct:!!values.direct,node:process.version,rows:[]}
const out=join(root,".kjs/dev")
const snapshot=()=>new Map(readdirSync(out,{recursive:true}).filter(p=>p.endsWith(".mjs")||p.endsWith(".d.mts")).map(f=>[f,statSync(join(out,f),{bigint:true}).mtimeNs]))
const sizes=chunks=>chunks.reduce((acc,c)=>{const buf=Buffer.from(c.code??c.source);acc.bytes+=buf.length;acc.gzip+=gzipSync(buf).length;return acc},{bytes:0,gzip:0})
let browser,server
try{
 browser=await chromium.launch({channel:"chrome",headless:true,args:["--disable-background-networking","--no-first-run"]})
 report.chrome=browser.version()
 for (const f of ["index.html","src","vendor","kotlin.json","tsconfig.json","vite.config.ts"])cpSync(join(src,f),join(root,f),{recursive:true})
 if(values.direct){
   for(const [f,m] of [["main.ts","App.kt"],["catalog.ts","App.kt"]]){
     const file=join(root,"src",f)
     writeFileSync(file,read(file).replace('"virtual:kotlin"','"./'+m+'"'))
   }
 }
 const pkg=json(join(src,"package.json"))
 cpSync(archive,join(root,"vendor/kjs.tgz"))
 pkg.devDependencies["@evil-kt/kjs"]="file:./vendor/kjs.tgz"
 writeFileSync(join(root,"package.json"),JSON.stringify(pkg))
 if(values.config)cpSync(values.config,join(root,"kotlin.json"))
 execFileSync("npm",["install","--ignore-scripts","--no-fund","--no-audit"],{cwd:root,stdio:"inherit"})
 writeFileSync(join(root,"probe.mjs"),'export { build, createServer } from "vite"\nexport { kotlinJs } from "@evil-kt/kjs/vite"')
 const {build,createServer,kotlinJs}=await import(pathToFileURL(join(root,"probe.mjs")))
 const t=performance.now()
 const res=await build({root,logLevel:"error",plugins:[kotlinJs()],build:{write:false}})
 const chunks=res.output.filter(c=>c.type==="chunk")
 const modules=chunks.flatMap(c=>Object.entries(c.modules))
 const size=f=>modules.filter(([id])=>f(id)).reduce((s,[,c])=>s+c.renderedLength,0)
 report.prod={js:sizes(chunks),css:sizes(res.output.filter(c=>c.fileName.endsWith(".css"))),all:sizes(res.output),runtimeCount:modules.filter(([id])=>id.endsWith("/dist/stdlib.mjs")).length,stdlib:size(id=>id.endsWith("/dist/stdlib.mjs")),kotlin:size(id=>id.includes("/.kjs/current/")),buildMs:Math.round(performance.now()-t)}
 if (!values.legacy) assert.equal(report.prod.runtimeCount,1)
 console.log("production",report.prod)
 output(report)
 process.env.NODE_ENV="development"
 const observer={name:"kjs:shelf-observer",transform(code,id){
  if(id!==join(root,"src/main.ts"))return
  return {map:null,code:code+`
import {nextTick as rendered} from "vue"
const instance=crypto.randomUUID()
if(import.meta.hot)import.meta.hot.on("vite:afterUpdate",async({updates})=>{
 await rendered()
 const draft=document.querySelector(".edit input")
 import.meta.hot.send("test:render",{instance,header:document.querySelector(".caption")?.textContent,cover:document.querySelector(".cover span")?.textContent,search:document.querySelector('input[type="search"]')?.value,filter:document.querySelector(".tab.selected")?.textContent,draft:draft?.value,focus:document.activeElement===draft,accepted:updates.map(u=>u.acceptedPath)})
})
`}
 }}
 const plugin=kotlinJs()
 server=await createServer({root,plugins:[plugin,observer],server:{host:"127.0.0.1",port:0},logLevel:"error"})
 await server.listen()
 const page=await browser.newPage()
 const errors=[]
 page.on("pageerror",e=>errors.push(e.message))
 page.setDefaultTimeout(12000)
 await page.goto(server.resolvedUrls.local[0])
 await page.locator(".tab").filter({hasText:"在读"}).click()
 await page.locator('input[type="search"]').fill("海风")
 await page.getByText("记录进度",{exact:true}).first().click()
 await page.locator(".edit input").fill("197")
 await pause(850)
 const files=["ShelfHeader","BookCover"].map(s=>join(root,"src",s+".kt"))
 const originals=files.map(read)
 let instance,prev=snapshot()
 for(const kind of ["text","logic","cover"])for(let i=0;i<15;i++){
    const j=+(kind==="cover")
    const next=j?originals[j].replace('subtitle.split(" ").joinToString(" ") { capitalize(it) }','subtitle.uppercase() + " · '+i+'"'):originals[0].replace('"私人阅读空间"',kind==="text"?'"阅读空间 '+i+'"':'"edition '+i+'".uppercase()')
    await pause(140)
    const ack=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error("timeout "+kind+"/"+i)),15000)
      const fn=d=>{server.ws.off("test:render",fn);clearTimeout(timer);resolve(d)}
      server.ws.on("test:render",fn)
    })
    const start=performance.now()
    writeFileSync(files[j],next)
    const data=await ack
    const ms=+(performance.now()-start).toFixed(1)
    const s=await plugin.api.lastBuildStats()
    instance??=data.instance
    assert.equal(data.instance,instance);assert.equal(data.focus,true);assert.equal(data.search,"海风");assert.match(data.filter,/^在读/);assert.equal(data.draft,"197")
    if (j) assert.ok(data.cover.endsWith(" · "+i),data.cover)
    else assert.equal(data.header,(kind==="text"?"阅读空间 ":"EDITION ")+i)
    const after=snapshot()
    const changed=[...after].filter(([p,v])=>prev.get(p)!==v).map(([p])=>basename(p))
    prev=after
    const row={kind,i,ms,total:s?.total,compiled:s?.files,accepted:data.accepted.map(p=>basename(p)),changed}
    if(!values.legacy) {
      const component=basename(files[j],".kt")+".mjs"
      assert.deepEqual(changed,[component])
      assert.deepEqual([...new Set(row.accepted)],[component])
      if(kind!=="text") {
        assert.deepEqual(s.files,[basename(files[j])])
        assert.equal(s.fir,"resident")
        assert.equal(s.backend,"resident")
      }
    }
    assert.deepEqual(errors,[])
    report.rows.push(row)
 }
 if (!values.legacy) {
   const source=files[0], good=read(source), overlay=page.locator("vite-error-overlay")
   const broken=good.replace('"edition 14".uppercase()', 'unknownHeader()')
   assert.notEqual(broken,good)
   for(const fixed of [good,good.replace("edition 14","restored")]) {
     writeFileSync(source,broken)
     await overlay.waitFor()
     assert.match(await overlay.locator(".frame").innerText(),/unknownHeader/)
     writeFileSync(source,fixed)
     await overlay.waitFor({state:"detached"})
     if (fixed!==good) await page.waitForFunction(()=>document.querySelector(".caption")?.textContent==="RESTORED")
     assert.equal(await page.locator(".edit input").inputValue(),"197")
     assert.equal(await page.locator('input[type="search"]').inputValue(),"海风")
     assert.match(await page.locator(".tab.selected").innerText(),/^在读/)
     assert.ok(await page.locator(".edit input").evaluate(e=>document.activeElement===e))
   }
   report.errorRecovery="undo, edit"
 }
 // Three warmups and twelve recorded samples per edit type.
 const stat=(a)=>{const b=a.sort((x,y)=>x-y);return {median:+((b[5]+b[6])/2).toFixed(1),p90:b[10]}}
 report.stats=Object.fromEntries(["text","logic","cover"].map(k=>{const rows=report.rows.filter(r=>r.kind===k&&r.i>=3);return [k,{dom:stat(rows.map(r=>r.ms)),worker:stat(rows.map(r=>r.total))}]}))
 console.log("summary",JSON.stringify(report.stats));output(report)
}finally{
  await Promise.allSettled([browser?.close(),server?.close()])
  rmSync(root,{recursive:true,force:true})
}
