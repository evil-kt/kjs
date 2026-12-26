import { linkedOutput } from "./linked-output.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { gzipSync } from "node:zlib"
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { build as viteBuild, createServer } from "vite"
import { installConsumer, stageConsumer, stageTypeScript } from "../scripts/klib.mjs"
import { developmentSession } from "../tool/index.mjs"
import { openIdeaProject } from "../tool/idea.mjs"
import { locate } from "../lib/packages.js"
import { runtimeVersions } from "../lib/toolchain.js"

const read = path => readFileSync(path,"utf8")
const write = (path, data) => writeFileSync(path,typeof data === "string" ? data : JSON.stringify(data))
const leaks = /\bjsinfer\b|(?:Shape|Deferred|row|lazy)_[a-f0-9]{24}|__signature|__KjsInt|kjs-producer-/
const repo = resolve(import.meta.dirname,"..")

test("the same two npm tarballs support TypeScript 6 and Kotlin in unrelated projects", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"kjs export tests-")))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const app = join(root,"kotlin")
  const { vendor } = stageConsumer(app,{standaloneRuntime:true})
  const client = join(root,"typescript")
  stageTypeScript(client,vendor)
  installConsumer(client)
  const tsc = join(client,"node_modules/typescript/bin/tsc")
  const invoke = (cwd, ...args) => execFileSync(process.execPath,args,{cwd,encoding:"utf8",stdio:"pipe"})

  await t.test("no kjs, compiler, KLIB, path mappings or producer sources on the TS side", () => {
    assert.ok(!existsSync(join(client,"node_modules/@evil-kt/kjs")))
    assert.ok(!existsSync(join(client,"kotlin.json")))
    assert.match(invoke(client,tsc,"--version"),/Version 6\./)
    const runtime = join(client,"node_modules/@evil-kt/stdlib/dist")
    for (const name of readdirSync(runtime)) if (name.endsWith(".klib"))
      renameSync(join(runtime,name),join(root,name))
    for (const name of ["records","lookup"]) {
      const pkg = join(client,"node_modules/@kjs-example",name)
      const manifest = JSON.parse(read(join(pkg,"package.json")))
      assert.equal(manifest.exports["."].types,"./dist/"+name+".d.mts")
      assert.equal(manifest.exports["."].import,"./dist/"+name+".mjs")
      const types = read(join(pkg,manifest.types))
      assert.doesNotMatch(types, leaks)
      assert.doesNotMatch(types, /class Pair\b|\bany\b/)
      assert.match(types,/import type \{ Pair \} from "@evil-kt\/stdlib"/)
      const js = read(join(pkg,manifest.exports["."].import))
      assert.match(js,/from "@evil-kt\/stdlib"/)
      assert.doesNotMatch(js,/class Pair\b|kotlin-kotlin-stdlib|function initMetadataForClass|__kjsStdlibPairLayout|\.kjs\/stage-/)
      renameSync(join(pkg,"dist",name+".klib"), join(root,name+".klib"))
      assert.deepEqual(readdirSync(join(pkg,"dist")).sort(),[name+".d.mts",name+".mjs"])
    }
    invoke(client,tsc)
    assert.equal(invoke(client,"dist/main.js").trim(), "Ada/4 KJS/7 editor\nShared Kotlin Pair Ada 4")
    const names = invoke(client,"--input-type=module","-e",
      'import * as r from "@kjs-example/records"; console.log(Object.keys(r).sort().join(","))')
    assert.equal(names.trim(), "entry,preset,record")
  })

  await t.test("check actual TS diagnostics with all expected-error comments removed", () => {
    const file = join(client,"src/inference.test.ts")
    const original = read(file)
    write(file,original.replace(/^\/\/ @ts-expect-error.*$/gm,""))
    const run = spawnSync(process.execPath,[tsc,"--noEmit","--pretty","false"],{cwd:client,encoding:"utf8"})
    write(file,original)
    assert.notEqual(run.status,0)
    const diagnostics = run.stdout.split("\n").filter(l=>l.includes("error TS"))
    assert.equal(diagnostics.length,12,run.stdout)
    assert.ok(diagnostics.every(line=>line.includes("inference.test.ts(")),run.stdout)
    for (const code of [2339,2345,2322,2540,18048]) assert.match(run.stdout,new RegExp("TS"+code+":"))
    assert.match(run.stdout,/email/)
    console.log("tsc diagnostics",diagnostics.map(l=>l.match(/error (TS\d+)/)[1]).join(" "))
  })

  await t.test("Node and Vite share Pair and Kotlin rejects an instance from a second runtime", async t => {
    const modules = join(client,"node_modules")
    const runtime = join(modules,"@evil-kt/stdlib/dist/stdlib.mjs")
    const installed = realpathSync(runtime)
    for (const module of ["records","lookup"]) {
      const pkg = join(modules,"@kjs-example",module)
      const dep = JSON.parse(read(join(pkg,"package.json")))
      assert.equal(dep.peerDependencies["@evil-kt/stdlib"],runtimeVersions.stdlib)
      assert.ok(!existsSync(join(pkg,"node_modules/@evil-kt/stdlib")))
      assert.equal(join(locate(pkg, "@evil-kt/stdlib"),"dist/stdlib.mjs"),installed)
    }
    const load = path => import(pathToFileURL(path))
    const {Pair} = await load(runtime)
    const a = await load(join(modules,"@kjs-example/records/dist/records.mjs"))
    const b = await load(join(modules,"@kjs-example/lookup/dist/lookup.mjs"))
    const item = a.entry("shared",12)
    assert.equal(item.constructor,Pair)
    assert.equal(b.isEntry(item),true)
    assert.equal(b.entryRank(item),12)
    assert.equal(b.isEntry({first:"shared",second:12}),false)
    const other = await import(pathToFileURL(runtime).href+"?second-copy")
    assert.notEqual(other.Pair,Pair)
    assert.equal(b.isEntry(new other.Pair("shared",12)),false)
    // vite.build sets NODE_ENV=production. Do not let it suppress the
    // Kotlin consumer's devDependencies when the next test runs npm ci.
    const previous = process.env.NODE_ENV
    t.after(() => {
      if (previous === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous
    })
    const result = await viteBuild({root:client,configFile:false,logLevel:"error",
      build:{write:false,target:"es2020",minify:true,rolldownOptions:{input:join(client,"src/main.ts")}}})
    const chunks = result.output.filter(x=>x.type==="chunk")
    assert.equal(chunks.length,1)
    const [chunk] = chunks
    assert.equal(chunk.moduleIds.filter(p=>p.endsWith("/@evil-kt/stdlib/dist/stdlib.mjs")).length,1)
    assert.deepEqual(chunk.imports,[])
    const file = join(client,"vite.mjs")
    write(file,chunk.code)
    assert.match(invoke(client,file),/Shared Kotlin Pair Ada 4/)
    const bytes = Buffer.byteLength(chunk.code), gzip = gzipSync(chunk.code).length
    console.log("[stdlib] Vite bytes", bytes, "gzip", gzip)
    assert.ok(bytes < 14000 && gzip < 4000, "unrelated stdlib code retained in the two-package app")
  })

  await t.test("Kotlin facade exports retain positional rows, nested imported types, names and ordinary declarations", async () => {
    installConsumer(app)
    const config = JSON.parse(read(join(app,"kotlin.json")))
    config.compilerOptions.generateDts = true
    config.platform = ["kotlin","es"]
    write(join(app,"kotlin.json"),config)
    const file = join(app,"src/Api.kt")
    const kt = `@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package example.client

import dev.kjs.JsSignature as Rule
import dev.kjs.JsView
import dev.kjs.jsinfer
import example.lookup.preset as badge
import example.records.preset
import example.records.record

@JsName("getProfile")
@JsExport
fun kotlinProfile() = record("user" to preset(), "card" to badge())

@JsExport fun users() = arrayOf(preset())
@JsExport fun maybe(flag: Boolean) = if (flag) preset() else null
@JsExport fun inspect(user: @JsView("{ name: string }") jsinfer) = record("label" to user.name)
@JsExport @Rule("<T>(value: T): T") fun echo(value: dynamic): jsinfer = value
@dev.kjs.JsIgnore fun hidden() = preset()
`
    write(file,kt)
    const ts = join(app,"src/check.ts")
    const caller = `import { getProfile, inspect, run, users, maybe, echo } from "virtual:kotlin"
const label: string = inspect(getProfile().user).label
const n: number = users()[0].meta.rank
const title: string | undefined = maybe(true)?.name
const code: string = echo(getProfile()).card.code
const result: string = run()
// @ts-expect-error hidden Kotlin symbols are not public
import { hidden } from "virtual:kotlin"
// @ts-expect-error a dependency is not implicitly re-exported
import { preset } from "virtual:kotlin"
// @ts-expect-error the argument view differs from the result
inspect({ label: "name" })
// @ts-expect-error the two same-named presets must resolve to different rows
getProfile().card.name
`
    write(ts,caller)
    const cli = join(app,"node_modules/@evil-kt/kjs/bin/kjs.mjs")
    const compile = () => invoke(app,cli,"compile")
    try { compile() } catch(e) { throw Error(e.stderr + "\n" + e.stdout) }
    const output = join(app,"dist/consumer.d.mts")
    const valid = linkedOutput(output)
    assert.doesNotMatch(valid,leaks)
    assert.doesNotMatch(valid,/\b(?:preset|kotlinProfile|hidden)\b/)
    assert.match(valid,/function run\(\): string/)
    const events = []
    const idea = await openIdeaProject(app,event => events.push(event))
    try {
      assert.deepEqual(events.map(e=>e.event), ["model","types"], events.at(-1)?.message)
      assert.equal(linkedOutput(events.at(-1).path),valid)
    } finally { await idea.close() }
    assert.match(compile(),/cache hit/)
    assert.equal(invoke(app,"run.mjs").trim(),"Ada/4 KJS/7")
    assert.equal(invoke(app,"--input-type=module","-e",`import * as api from './dist/consumer.mjs'
      if ('preset' in api || 'record' in api) throw Error("leaked a dependency export")
      const profile = api.getProfile()
      console.log(api.inspect(profile.user).label, api.echo(profile.card).code, api.users()[0].meta.rank, api.maybe(false))`).trim(),"Ada KJS 3 null")
    write(ts,caller + "getProfile().user.meta.rank = 'oops'\n")
    assert.throws(compile,/TS2322/)
    assert.equal(linkedOutput(output),valid)
    write(ts,caller)
    write(file,kt.replace("<T>(value: T): T","<T>(value: T, extra: T): T"))
    assert.throws(compile,/@JsSignature parameters do not match/)
    assert.equal(linkedOutput(output),valid)
  })
})

test("Vite dev declarations use the same FIR contracts across resident edits",async t=>{
  const root = mkdtempSync(join(repo,".kjs/dts-hmr-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const f of ["src","package.json","kotlin.json","tsconfig.json"])cpSync(join(repo,"examples/kvue-vite",f),join(root,f),{recursive:true})
  cpSync(join(repo,"examples/klib/records/src/Records.kt"),join(root,"src/Records.kt"))
  const check = join(root,"src/check.ts")
  write(check,`import { preset, record } from "virtual:kotlin"
const profile = record(["user",preset()])
const rank: number = profile.user.meta.rank
// @ts-expect-error check we retained the exact keys
profile.email`)
  const session = developmentSession(root)
  try {
    const first = await session.build({})
    const dts = linkedOutput(first.types)
    assert.doesNotMatch(dts,leaks)
    assert.match(dts,/record<const Entries/)
    assert.match(dts,/rank: number/)
    const server = await createServer({
      root, configFile:false, appType:"custom", logLevel:"error",
      server:{ middlewareMode:true, hmr:false, watch:null },
      optimizeDeps:{noDiscovery:true},
      resolve:{alias:{ ...first.localModules, "virtual:kotlin":first.js }}
    })
    try {
      const app = await server.ssrLoadModule("/.kjs/dev/shelf.mjs")
      assert.equal(app.record(["a",app.preset()]).a.meta.rank,3)
    } finally { await server.close() }
    const edit = join(root,"src/ShelfHeader.kt")
    write(edit,read(edit).replace('"私人阅读空间"','"changed".uppercase()'))
    const changed = await session.build({})
    assert.equal(changed.stats.mode,"incremental")
    assert.deepEqual(changed.stats.files,[basename(edit)])
    assert.equal(linkedOutput(changed.types),dts)
    write(check,read(check)+"\nprofile.user.meta.rank = 'bad'\n")
    await assert.rejects(session.build({}),/TS2322/)
    assert.equal(linkedOutput(changed.types),dts)
  } finally {await session.close()}
})
