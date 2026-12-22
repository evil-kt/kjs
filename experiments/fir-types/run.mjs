// Isolated compiler experiment. Nothing gets installed into the normal kjs
// compiler cache, plugin directories, or the user's IDEA installation.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { unzipSync } from "fflate"
import { compilePlugin, compileKotlin } from "../../lib/kotlin.js"
import { provision } from "../../lib/toolchain.js"
import { pluginDir, emitPublicModule } from "../../tool/compiler.mjs"
import { embedProjections, projectionLibraries, snapshotLibrary } from "../../tool/klib.mjs"
import { createInference } from "../../tool/infer.mjs"
import { node, version, encodeTree } from "../../tool/type-ir.mjs"

const dir = import.meta.dirname
const repo = resolve(dir, "../..")
const matrix = process.argv.includes("--matrix")
const tools = await provision({ kotlin:process.env.KOTLIN ?? "2.5.0", projection:true, runtime:"managed" })
const cache = join(repo,".kjs/fir-types",tools.kotlinVersion)
mkdirSync(cache,{recursive:true})
const root = mkdtempSync(join(cache,"run-"))
const src = join(root,"src"), plugin = join(root,"plugin"), entry = join(root,"entry")
const read = path => readFileSync(path,"utf8")
const put = (file, value) => writeFileSync(file,value)
for (const folder of [src,plugin,join(entry,"META-INF/services")]) mkdirSync(folder,{recursive:true})
console.log("[probe]",root)

const production = await pluginDir(tools)
const hookFiles = ["types/TypeCheckerState","fir/resolve/ScopeUtilsKt","fir/types/ConeInferenceContext"]

// Only the negative controls use a modified plugin. All positive probes use
// the production plugin, its compiler overlay and the real metadata writer.
async function controls() {
  for (const [i,cls] of hookFiles.entries()) {
    const file = "org/jetbrains/kotlin/"+cls+".class"
    cpSync(join(production,"overlay",file),join(root,all[i],file))
  }
  const fir = join(repo,"compiler/fir")
  const sources = readdirSync(fir).filter(n=>n.endsWith(".kt")).map(name=>{
    const file=join(fir,name)
    const replacements={
      "QueryRegistrar.kt": ["IrGenerationExtension.registerExtension(LowerJsMembers())",
        'if (System.getenv("KJS_PROBE_LOWER") != "0") IrGenerationExtension.registerExtension(LowerJsMembers())'],
      "TsView.kt": ["if (attribute !is TsView) return null",
        'if (attribute !is TsView || System.getenv("KJS_PROBE_METADATA") == "0") return null'],
      "FirTsTypes.kt": ["val base = inferId.constructClassLikeType(emptyArray(),false)",
        "val base = experimentalType(inferId.constructClassLikeType(emptyArray(),false))"]
    }
    const change=replacements[name]
    if(!change)return file
    const code=read(file)
    assert.equal(code.split(change[0]).length,2,name)
    put(join(src,name),code.replace(...change))
    return join(src,name)
  })
  sources.push(...["Native.kt","Overlay.kt","Survey.kt"].map(f=>join(dir,f)))
  await compilePlugin(sources,plugin,tools)
  put(join(entry,"META-INF/services/org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar"),"dev.kjs.query.QueryCliRegistrar\n")
  execFileSync(tools.java,["-cp",[plugin,...tools.compiler].join(delimiter),"dev.kjs.probe.OverlayKt",root,
    tools.compiler.find(f=>f.includes("kotlin-compiler-embeddable-"))],{stdio:"inherit"})
}

// No TS query service exists. The consumer starts in a fresh JVM with an
// snapshot built only from the dependency KLIB, without a local TS program.
function snapshot(name, plan, rules = []) {
  const payload = encodeTree(node("snapshot",version,node("environment",name),node("fallback","error"),plan,...rules))
  const path = join(root,name)
  put(path+".ir",createHash("sha256").update(payload).digest("hex")+"\n"+payload)
  return relative(process.cwd(),path)
}

const fixture = read(join(dir,"Fixture.kt"))
const contracts = new Set([...fixture.matchAll(/@JsSignature\((?:"""([^]*?)"""|"([^"]+)")\)/g)].map(m=>m[1]??m[2]))
for (const file of ["Fixture","Good","Bad","Limits","Overloads"]) {
  for (const m of read(join(dir,file+".kt")).matchAll(/@JsView\("([^"]+)"\)/g)) contracts.add("(): "+m[1])
}
const service = createInference("",dir)
const upstream = snapshot("producer",service.plan(),[...contracts].map(c=>node("contract",c,service.contractPlan(c))))
service.dispose()
const pair = ["subtyping","members"], all = [...pair,"nullableUnion"]
if (matrix) await controls()
const summary = {}
const pass = (label, info) => {
  summary[label] = info
  console.log("[ok]",label, info)
  put(join(root,"results.json"), JSON.stringify(summary,null,2)+"\n")
}

async function compile(label, file, { hooks = all, mode = "carrier", link = false, from, lower = true, metadata = true } = {}) {
  const work = join(root,label), out = join(work,"out")
  mkdirSync(work,{recursive:true})
  const standard = hooks === all && mode === "carrier" && lower && metadata
  const compiler = standard ? tools.compiler : [...hooks.map(p=>join(root,p)),plugin,...tools.compiler]
  const files = [...(from ? [] : [join(dir,"Fixture.kt")]),join(dir,file+".kt")]
  const libraries = [...tools.libraries,...(from ? [from] : [])]
  const name = from ? "client" : "demo"
  process.env.KJS_PROBE_MODE = mode
  const indices = from ? projectionLibraries([from]) : []
  const socket = from ? snapshot("consumer",node("plan",version,node("definitions")),indices.map(snapshotLibrary)) : upstream
  const index = join(work,"projections.json")
  process.env.KJS_PROBE_METADATA = metadata ? "1" : "0"
  process.env.KJS_PROBE_LOWER = lower ? "1" : "0"
  for (const key of ["KJS_INFERENCE_MODE"]) delete process.env[key]
  try {
    await compileKotlin(files,name,work,out,standard ? production : entry,{socket,index},
      { kind:link?"library":"klib", tools:{ ...tools, compiler, libraries } })
  } catch (error) {
    put(join(work,"diagnostics.txt"),error.message)
    return { error:error.message }
  }
  const klib = join(out,name+".klib")
  const data=existsSync(index)?embedProjections(klib,index,name,indices):null
  const zip = unzipSync(readFileSync(klib))
  const content = Object.values(zip).map(b=>Buffer.from(b).toString("latin1")).join("\n")
  assert.doesNotMatch(content,/Shape_[0-9a-f]{24}|Deferred_[0-9a-f]{24}/)
  assert.ok(!Object.keys(zip).some(key => key.includes("package_dev.kjs.projections")))
  if (!from) {
    const linkdata = Object.entries(zip).filter(([key])=>key.endsWith(".knm")).map(([,b])=>Buffer.from(b).toString("latin1")).join("")
    assert.equal(/row_[a-f0-9]{24}/.test(linkdata),metadata,label)
  }
  if (!link) return {klib}
  const nativeTypes=read(join(out,name+".d.mts"))
  emitPublicModule(out,name,data,indices)
  const path = join(out,name+".mjs")
  const js = read(path)
  if (lower) assert.doesNotMatch(js,/IrLinkageError|Shape_[0-9a-f]{24}/)
  return {klib, js, nativeTypes, dts:read(join(out,name+".d.mts")), api:await import(pathToFileURL(path))}
}

function success(result) {
  assert.ok(!result.error,result.error)
  return result
}

function diagnostics({error}) {
  assert.ok(error?.startsWith("Kotlin/JS frontend failed"),error ?? "unexpected success")
  assert.doesNotMatch(error,/exception:|NoWhenBranchMatchedException|TS inference service unavailable/)
  return error
}

const invalid = ["val fail:", "v = wrong", "consume(wrong)", 'consume(record("name" to 42))']
const access = ["wide.email", 'wide.meta.rank = "four"', "val badRead:", "choose(wide, narrow, flag).meta", "(if (flag) wide else narrow).meta"]
async function checkBad(label, hooks, mode = "carrier") {
  const errors = diagnostics(await compile(label,"Bad",{hooks,mode}))
  for (const fragment of invalid) assert.equal(errors.includes(fragment),hooks.includes("subtyping"),errors)
  for (const fragment of access) assert.ok(errors.includes(fragment),errors)
  assert.equal(/actual type is 'String', but 'Int' was expected/i.test(errors),hooks.includes("members"),errors)
  pass(label,errors.match(/: error: /g).length + " errors on intentionally invalid statements")
}

const base = success(await compile("base","Good",{link:true}))
assert.match(base.js,/wide\.meta\.rank = /)
assert.equal(base.api.run(true),"Ada/Ada/Ada/Ada/4")
assert.equal(base.api.run(false),"Bob/Bob/Ada/Ada/4")
pass("base","both JS branches, no per-record classifiers")
const nullable = success(await compile("nullable","Nullable",{link:true}))
assert.equal(nullable.api.nullable(true),"Ada/3")
assert.equal(nullable.api.nullable(false),"empty")
pass("nullable","safe call and smart cast")
await checkBad("diagnostics",all)
const limits = diagnostics(await compile("limits","Limits"))
for (const line of ["obj.name =", "consume(obj)", "val x:", "bounded(bad)", "acceptsNames(listOf(bad))",
  "consume(no)", "no.name", "expected = listOf(bad)", "val wrongMember:"]) {
  assert.ok(limits.includes(line),limits)
}
assert.doesNotMatch(limits,/no\?\.name/)
pass("limits","read-only, bounds, nullability, List<T>")
const client = success(await compile("linked","Downstream",{from:base.klib,link:true}))
assert.equal(client.api.linked(),"Ada/4")
pass("linked","Ada/4 with declarations from KLIB only")

if (matrix) {
  await checkBad("no-hooks",[])
  await checkBad("only-members",["members"])
  await checkBad("only-subtyping",["subtyping"])
  const lost = diagnostics(await compile("no-union","Nullable",{hooks:pair}))
  assert.match(lost,/unresolved reference 'name'/i)
  pass("no-union","missing field on safe access")
  const unlowered = success(await compile("no-lowering","Good",{link:true,lower:false}))
  assert.throws(()=>unlowered.api.run(true),/No property accessor found|IrLinkageError/)
  pass("no-lowering","dangling accessor at runtime")
  const bare = success(await compile("no-metadata","Good",{metadata:false}))
  const missing = diagnostics(await compile("bare-consumer","Downstream",{from:bare.klib}))
  assert.match(missing,/unresolved reference 'meta'/i)
  pass("no-metadata","lost concrete return type across KLIB")
  const clash = diagnostics(await compile("overloads","Overloads"))
  assert.match(clash,/same IR signature.*select\(dev.kjs.jsinfer\)/i)
  pass("overloads","same erased IR signature despite distinct @JsName")
  const published = success(await compile("public-dts","Export",{link:true}))
  assert.equal(published.api.expose().meta.rank,3)
  assert.match(published.nativeTypes,/function expose\(\): jsinfer/)
  assert.doesNotMatch(published.dts,/jsinfer|row_[a-f0-9]{24}/)
  assert.match(published.dts,/function expose\(\): \{ meta: \{ rank: number \}; name: string \}/)
  pass("public-dts","native jsinfer replaced by the nested public result")

  // These are isolated compiler processes. Assert the precise missing
  // compiler branch, not simply a non-zero exit or an arbitrary exception.
  async function boundary(label, file, mode, extra, method) {
    const { error } = await compile(label,file,{hooks:[...pair,...extra],mode})
    assert.ok(error && /NoWhenBranchMatchedException|(?:Not supported|sealed): class org.jetbrains.kotlin.fir.types.ConeTsClass/.test(error)
      && error.includes(method),error ?? label)
    pass(label,"blocked at " + method)
  }
  await boundary("new-type","Good","raw",[],"TypeUtilsKt.withAttributes")
  await boundary("new-type-attrs","Good","raw",["attributes"],"ConeTypeUtilsKt.getConstructor")
  await boundary("new-type-ctor","Good","raw",["attributes","constructorOf"],"AbstractConeSubstitutor.substituteRecursive")
  await boundary("class-type","Good","class",[],"TypeUtilsKt.withAttributes")
  const wrap = success(await compile("class-sample","Good",{hooks:[...pair,"attributes"],mode:"class",link:true}))
  assert.equal(wrap.api.run(true),base.api.run(true))
  assert.equal(wrap.api.run(false),base.api.run(false))
  pass("class-sample","class-like wrapper can run the basic example")
  await boundary("class-null","Limits","class",["attributes"],"TypeUtilsKt.withNullability")
  if (tools.kotlinVersion === "2.5.0") {
    await boundary("class-receiver","Limits","class",["nullability"],"ResolveUtilsKt.simplifyForReceiverInfo")
  } else {
    const errors = diagnostics(await compile("class-receiver","Limits",{hooks:[...pair,"nullability"],mode:"class"}))
    assert.match(errors,/unresolved reference 'name'/i)
    pass("class-receiver","2.4.21 reaches ordinary diagnostics, no nullable-union hook here")
  }
}
