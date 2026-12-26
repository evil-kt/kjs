import { linkedOutput } from "./linked-output.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { extract } from "tar"
import { build as viteBuild } from "vite"
import { compileProject } from "../tool/compile.mjs"
import { projectAt } from "../tool/project.mjs"
import { provision } from "../lib/toolchain.js"

const repo = resolve(import.meta.dirname,"..")
const write = (file, value) => writeFileSync(file,typeof value==="string"?value:JSON.stringify(value))
const stdlib = "@evil-kt/stdlib"
const environment = name => ({
  name, platform:"kotlin", compilerPlugins:[], ksp:[],
  output:{type:"library",dir:"dist"}
})
const sources = {
  producer:`
    @JsExport fun items(): Any = arrayListOf("hello", "world")
    @JsExport fun dict(): Any = mapOf("a" to 1, "b" to 2)
    @JsExport fun problem(): Any = IllegalArgumentException("sample")
    @JsExport fun unit(): Any = Unit
    @JsExport fun boxed(): Any = "name" to 3
  `,
  reader:`
    @JsExport fun joined(o: Any) = if (o is List<*>) o.joinToString("-") else "missing"
    @JsExport fun value(o: Any) = if (o is Map<*, *>) o["a"].toString() else "missing"
    @JsExport fun msg(o: Any) = if (o is IllegalArgumentException) o.message else "missing"
    @JsExport fun isUnit(o: Any) = o === Unit
    @JsExport fun first(o: Any) = if (o is Pair<*, *>) o.first.toString() else "missing"
  `
}

test("shared ESM ABI across independent Kotlin/JS link jobs", async t=>{
  const root = realpathSync(mkdtempSync(join(tmpdir(),"kjs shared runtime-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  execFileSync(process.execPath,[join(repo,"packages/stdlib/pack.mjs"),root,"--reference"])
  const dir = join(root,"node_modules",stdlib)
  mkdirSync(dir,{recursive:true})
  await extract({file:join(root,"evil-kt-stdlib-2.5.0.tgz"),cwd:dir,strip:1})
  const project = name => join(root,name)
  // Pass ordinary consumer code through the production bundler, with no
  // Kotlin plugin, module aliases, externals or special treeshaking options.
  async function bundled(source) {
    const input = join(root,"client.mjs"), file = join(root,"bundle.mjs")
    write(input,source)
    const result = await viteBuild({root,configFile:false,logLevel:"error",
      build:{write:false,target:"es2020",minify:true,rolldownOptions:{input}}})
    const chunks = result.output.filter(x=>x.type==="chunk")
    assert.equal(chunks.length,1)
    assert.deepEqual(chunks[0].imports,[])
    assert.equal(chunks[0].moduleIds.filter(s=>s.endsWith("/@evil-kt/stdlib/dist/stdlib.mjs")).length,1)
    write(file,chunks[0].code)
    return JSON.parse(execFileSync(process.execPath,[file],{encoding:"utf8",stdio:"pipe"}))
  }
  for (const [name,kt] of Object.entries(sources)) {
    const app = project(name)
    mkdirSync(join(app,"src"),{recursive:true})
    write(join(app,"src/Lib.kt"),"@file:OptIn(kotlin.js.ExperimentalJsExport::class)\n"+kt)
    write(join(app,"package.json"),{name,dependencies:{[stdlib]:"2.5.0"}})
    write(join(app,"kotlin.json"),environment(name))
  }

  await t.test("npm provides the pinned kjs KLIB once and the link-only stub stays off the frontend path",async()=>{
    const settings = projectAt(project("producer")).tools
    const tools = await provision(settings)
    assert.equal(tools.stdlib,join(dir,"dist/kotlin-stdlib-js.klib"))
    assert.deepEqual(tools.classpath,[tools.stdlib])
    assert.equal(tools.stdlibAbi,"kjs-js-collections-v2")
    const local = await provision({...settings,sharedStdlib:undefined})
    assert.deepEqual(readFileSync(tools.stdlib),readFileSync(local.stdlib))
    await assert.rejects(provision({...settings,sharedStdlib:{...settings.sharedStdlib,klib:settings.sharedStdlib.layout}}),
      /does not match Kotlin/)
  })

  await t.test("the virtual consumer preserves the published Kotlin 2.5.0 ESM surface",async()=>{
    // Both reference.mjs and the package come from the current linker. An
    // independent baseline catches exports missing from both (including the
    // two suspend adapters generated for iterator and DeepRecursive).
    const previous=join(root,"previous")
    mkdirSync(previous)
    await extract({file:join(repo,"examples/klib/consumer/vendor/evil-kt-stdlib-0.0.1-2.5.0.tgz"),
      cwd:previous,strip:1})
    for (const file of ["stdlib.mjs","per-file.mjs"]) {
      const expected=await import(pathToFileURL(join(previous,"dist",file)))
      const actual=await import(pathToFileURL(join(dir,"dist",file)))
      const keys=Object.keys(expected)
      assert.equal(keys.length,7794)
      assert.deepEqual(Object.keys(actual),keys)
      for (const key of keys) assert.equal(typeof actual[key],typeof expected[key],key)
    }
    assert.deepEqual(readFileSync(join(dir,"dist/stdlib.d.mts")),readFileSync(join(previous,"dist/stdlib.d.mts")))
    for (const file of [join(root,"reference.mjs"),join(dir,"dist/stdlib.mjs"),join(dir,"dist/per-file.mjs")])
      assert.ok(!readFileSync(file,"utf8").includes("kjs-stdlib-consumer"),file)
  })

  await t.test("the package keeps the original bindings, class metadata and numeric hash semantics",async()=>{
    const before = await import(pathToFileURL(join(root,"reference.mjs")))
    const after = await import(pathToFileURL(join(dir,"dist/stdlib.mjs")))
    assert.deepEqual(Object.keys(after),Object.keys(before))
    const summary = x => [typeof x, x?.$metadata$?.kind, x?.$metadata$?.simpleName]
    for (const [k,v] of Object.entries(before)) {
      assert.deepEqual(summary(after[k]),summary(v),k)
      if (typeof v !== "function" && (v == null || typeof v !== "object")) assert.equal(after[k],v,k)
    }
    const values = "[-0,0,1,-1,NaN,Infinity,-Infinity,2147483647,-2147483648,2147483648,-2147483649,3.125,Number.MIN_VALUE]"
    const actual = await bundled(`import { Pair } from "@evil-kt/stdlib"
      const hashes = ${values}.map(value=>new Pair("a",value).hashCode())
      const a = new Pair("k", 1)
      console.log(JSON.stringify([hashes,Pair.$metadata$.simpleName,a.copy().equals(a),a.toString()]))`)
    const expected = [-0,0,1,-1,NaN,Infinity,-Infinity,2147483647,-2147483648,2147483648,-2147483649,3.125,Number.MIN_VALUE]
      .map(value=>new before.Pair("a",value).hashCode())
    assert.deepEqual(actual,[expected,"Pair",true,"(k, 1)"])
  })

  await t.test("a single companion or state import retains its eager initialization",async()=>{
    const original = await import(pathToFileURL(join(root,"reference.mjs")))
    for (const kind of ["Char","Long"]) {
      for (const suffix of ["$Companion$instance","$static_init_state"]) {
        const keys = Object.keys(original).filter(k=>k.startsWith(kind+suffix))
        assert.equal(keys.length,1)
        const [key] = keys
        const actual = await bundled(`import { ${key} as value } from "@evil-kt/stdlib"
          console.log(JSON.stringify(value))`)
        assert.deepEqual(actual,JSON.parse(JSON.stringify(original[key])))
      }
    }
  })

  async function build(perFile) {
    const loaded = []
    for (const name of Object.keys(sources)) {
      const config = environment(name)
      if (!perFile) config.compilerOptions={freeCompilerArgs:["-Xir-per-module"]}
      const path = project(name)
      write(join(path,"kotlin.json"),config)
      const result = await compileProject(path)
      assert.equal(result.changed,true)
      assert.equal((await compileProject(path)).changed,false)
      const js = linkedOutput(result.js)
      assert.ok(js.includes(stdlib))
      assert.doesNotMatch(linkedOutput(result.types),/StdlibPairLayout|class Pair/)
      assert.doesNotMatch(js,/kotlin-kotlin-stdlib|class Pair |class IllegalArgumentException /)
      loaded.push(await import(pathToFileURL(result.js).href+"?files="+perFile))
    }
    return loaded
  }
  await t.test("Kotlin class, interface, exception, Unit and non-exported Pair fields interoperate",async()=>{
    const [a,b]=await build(true)
    assert.equal(b.joined(a.items()),"hello-world")
    assert.equal(b.value(a.dict()),"1")
    assert.equal(b.msg(a.problem()),"sample")
    assert.equal(b.isUnit(a.unit()),true)
    assert.equal(b.first(a.boxed()),"name")
    assert.deepEqual(await bundled(`import * as a from "./producer/dist/producer.mjs"
      import * as b from "./reader/dist/reader.mjs"
      console.log(JSON.stringify([b.joined(a.items()),b.value(a.dict()),b.msg(a.problem()),
        b.isUnit(a.unit()),b.first(a.boxed()),a.unit() === a.unit()]))`),
      ["hello-world","1","sample",true,"name",true])
  })
  await t.test("module and per-file outputs share the same constructors and singleton state",async()=>{
    const {producer,reader}=Object.fromEntries(await Promise.all(Object.keys(sources).map(async name=>
      [name,await import(pathToFileURL(join(project(name),"dist",name+".mjs")))])))
    const [a,b]=await build(false)
    const {Pair}=await import(pathToFileURL(join(dir,"dist/stdlib.mjs")))
    const sharedPair=new Pair("shared",1)
    for (const source of [producer,a]) {
      const pair=source.boxed()
      assert.equal(pair.constructor,Pair)
      assert.equal(pair instanceof Pair,true)
      for (const consumer of [reader,b]) {
        assert.equal(consumer.first(pair),"name")
        assert.equal(consumer.first(sharedPair),"shared")
        assert.equal(consumer.isUnit(source.unit()),true)
      }
    }
    assert.equal(producer.unit(),a.unit())
    assert.equal(producer.problem().constructor,a.problem().constructor)
    assert.equal(reader.msg(a.problem()),"sample")
  })
  await t.test("reject unsupported configurations and modified runtimes before compilation",()=>{
    const app = project("reader")
    const config = environment("reader")
    for (const flag of ["-Xir-dce","-Xir-minimized-member-names"]) {
      write(join(app,"kotlin.json"),{...config,compilerOptions:{freeCompilerArgs:[flag]}})
      assert.throws(()=>projectAt(app),/JS bundler/)
    }
    write(join(app,"kotlin.json"),config)
    write(join(app,"package.json"),{name:"reader",peerDependencies:{[stdlib]:"^2.5.0"}})
    assert.throws(()=>projectAt(app),/Pin the/)
    write(join(app,"package.json"),{name:"reader",dependencies:{[stdlib]:"2.5.0"}})
    write(join(dir,"dist/stdlib.mjs"),"throw Error('never executed')")
    assert.throws(()=>projectAt(app),/integrity mismatch/)
  })
})
