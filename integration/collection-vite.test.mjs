import assert from "node:assert/strict"
import {cpSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import test from "node:test"
import {extract} from "tar"
import {build} from "vite"
import {developmentSession} from "../tool/index.mjs"
import {kotlinJs} from "../tool/vite.mjs"

test("native Map/Set exports survive Vite tree shaking and a resident edit",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs collection vite-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const read=file=>readFileSync(join(root,file),"utf8")
  const write=(file,data)=>writeFileSync(join(root,file),typeof data==="string"?data:JSON.stringify(data))
  const examples=join(import.meta.dirname,"../examples")
  cpSync(join(examples,"native-collections/src"),join(root,"src"),{recursive:true})
  const dir=join(root,"node_modules/@evil-kt/stdlib")
  mkdirSync(dir,{recursive:true})
  await extract({file:join(examples,"klib/consumer/vendor/evil-kt-stdlib-2.5.0.tgz"),cwd:dir,strip:1})
  write("package.json",{name:"shelf",type:"module",dependencies:{"@evil-kt/stdlib":"2.5.0"}})
  write("kotlin.json",{name:"shelf",platform:"browser",typescript:{fallback:"error"},
    compilerOptions:{freeCompilerArgs:["-Xir-per-file"]},output:{type:"library",stdlib:"@evil-kt/stdlib"}})
  write("src/entry.ts",`
    import {pageCounts,labels,readingList,languages} from "./Main.kt"
    const pages: Map<string,number> = pageCounts()
    const tags: Set<string> = labels()
    const books = readingList()
    const names: ReadonlySet<string> = languages()
    export const result = [pages instanceof Map,tags instanceof Set,books instanceof Map,
      pages.set("js",90).get("kt"),tags.add("js").size,books.get("js")!.title,names.has("javascript")]
  `)
  const bundle=await build({root,configFile:false,logLevel:"error",plugins:[kotlinJs()],
    build:{lib:{entry:join(root,"src/entry.ts"),formats:["es"]},write:false,minify:true}})
  const chunk=[bundle].flat().flatMap(b=>b.output).find(c=>c.isEntry)
  assert.equal(chunk.moduleIds.filter(id=>id.endsWith("/@evil-kt/stdlib/dist/stdlib.mjs")).length,1)
  write("built.mjs",chunk.code)
  assert.deepEqual((await import(join(root,"built.mjs"))).result,[true,true,true,120,2,"JavaScript (90)",true])
  const session=developmentSession(root)
  try {
    await session.build()
    const source="src/Main.kt",original=read(source)
    const js=".kjs/dev/kotlin_shelf/Main.mjs",before=read(js)
    const types=".kjs/dev/kotlin_shelf/Main.export.d.mts",declaration=read(types)
    assert.match(declaration,/Map<string, number>/)
    assert.match(declaration,/ReadonlySet<string>/)
    write(source,original.replace("addToShelf(counts, tags)",'addToShelf(counts, setOf("kt"))'))
    await assert.rejects(session.build(),/TS2345.*ReadonlySet/)
    assert.equal(read(js),before)
    write(source,original.replace('check(counts["js"] == 90.0','check(counts.getValue("js") == 90.0'))
    const changed=await session.build()
    assert.equal(changed.stats.fir,"resident")
    assert.equal(changed.stats.backend,"resident")
    assert.deepEqual(changed.stats.files,["Main.kt"])
    assert.deepEqual(changed.changedModules,[join(root,js)])
    assert.notEqual(read(js),before)
    assert.equal(read(types),declaration)
    // A damaged replacement must not displace the published graph. A new
    // valid module identity must retire the complete prior compiler state.
    const manifest="node_modules/@evil-kt/stdlib/package.json"
    const old=JSON.parse(read(manifest)), previous=read(js)
    write(manifest,{...old,kjsStdlib:{...old.kjsStdlib,abi:"incompatible"}})
    await assert.rejects(session.build(),/Incompatible.*standard library/)
    assert.equal(read(js),previous)
    write(manifest,{...old,description:"replacement runtime"})
    const replacement=await session.build()
    assert.equal(replacement.stats.mode,"cold")
    assert.equal(replacement.stats.fir,"prime")
    assert.equal((await session.build()).changed,false)
  } finally {await session.close()}
})

