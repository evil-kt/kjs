// Use the production frontend in separate JVMs and a disconnected snapshot.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { unzipSync } from "fflate"
import { compileKotlin } from "../../lib/kotlin.js"
import { provision } from "../../lib/toolchain.js"
import { pluginDir, emitPublicModule } from "../../tool/compiler.mjs"
import { embedProjections, projectionLibraries, snapshotLibrary } from "../../tool/klib.mjs"
import { createInference } from "../../tool/infer.mjs"
import { node, version, encodeTree } from "../../tool/type-ir.mjs"

const dir = import.meta.dirname
const repo = resolve(dir, "../..")
const matrix = process.argv.includes("--matrix")
const tools = await provision({ kotlin:process.env.KOTLIN ?? "2.5.0", projection:true, runtime:process.platform==="win32" ? "system" : "managed" })
const cache = join(repo,".kjs/fir-types",tools.kotlinVersion)
mkdirSync(cache,{recursive:true})
const root = mkdtempSync(join(cache,"run-"))
const read = path => readFileSync(path,"utf8").replace(/\r\n?/g,"\n")
const put = (file, value) => writeFileSync(file,value)
console.log("[probe]",root)

const production = await pluginDir(tools)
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
const summary = {}
const pass = (label, info) => {
  summary[label] = info
  console.log("[ok]",label, info)
  put(join(root,"results.json"), JSON.stringify(summary,null,2)+"\n")
}

async function compile(label, file, { link = false, from } = {}) {
  const work = join(root,label), out = join(work,"out")
  mkdirSync(work,{recursive:true})
  put(join(work,"fir-bindings"),from ? "p other" : "p sample")
  const files = [...(from ? [] : [join(dir,"Fixture.kt")]),join(dir,file+".kt")]
  const libraries = [...tools.libraries,...(from ? [from] : [])]
  const name = from ? "client" : "demo"
  const indices = from ? projectionLibraries([from]) : []
  const socket = from ? snapshot("consumer",node("plan",version,node("definitions")),indices.map(snapshotLibrary)) : upstream
  const index = join(work,"projections.json")
  for (const key of ["KJS_INFERENCE_MODE"]) delete process.env[key]
  try {
    await compileKotlin(files,name,work,out,production,{socket,index},
      { kind:link?"library":"klib", tools:{ ...tools, libraries } })
  } catch (error) {
    put(join(work,"diagnostics.txt"),error.message)
    return { error:error.message }
  }
  const klib = join(out,name+".klib")
  const data=existsSync(index)?embedProjections(klib,index,name,indices):null
  const zip = unzipSync(readFileSync(klib))
  const content = Object.values(zip).map(b=>Buffer.from(b).toString("latin1")).join("\n")
  assert.doesNotMatch(content,/Shape_[0-9a-f]{24}|Deferred_[0-9a-f]{24}|dev\.kjs\.editor/)
  assert.ok(!Object.keys(zip).some(key => key.includes("package_dev.kjs.projections")))
  if (!from) {
    const linkdata = Object.entries(zip).filter(([key])=>key.endsWith(".knm")).map(([,b])=>Buffer.from(b).toString("latin1")).join("")
    assert.equal(/row_[a-f0-9]{24}/.test(linkdata),true,label)
  }
  if (!link) return {klib}
  const nativeTypes=read(join(out,name+".d.mts"))
  emitPublicModule(out,name,data,indices)
  const path = join(out,name+".mjs")
  const js = read(path)
  // Without DCE the stdlib also declares the error class and throw helper.
  assert.doesNotMatch(js,/(?<!function )\bthrowIrLinkageError\(|Shape_[0-9a-f]{24}/)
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
async function checkBad(label) {
  const errors = diagnostics(await compile(label,"Bad"))
  for (const fragment of invalid) assert.ok(errors.includes(fragment),errors)
  for (const fragment of access) assert.ok(errors.includes(fragment),errors)
  assert.match(errors,/actual type is 'String', but 'Int' was expected/i)
  pass(label,errors.match(/: error: /g).length + " errors on intentionally invalid statements")
}

const base = success(await compile("base","Good",{link:true}))
assert.match(base.js,/wide\.meta\.rank = /)
assert.equal(base.api.run(true),"Ada/Ada/Ada/Ada/4")
assert.equal(base.api.run(false),"Bob/Bob/Ada/Ada/4")
pass("base","both JS branches, no leaked classifiers")
const nullable = success(await compile("nullable","Nullable",{link:true}))
assert.equal(nullable.api.nullable(true),"Ada/3")
assert.equal(nullable.api.nullable(false),"empty")
pass("nullable","safe call and smart cast")
await checkBad("diagnostics")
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
  const clash = diagnostics(await compile("overloads","Overloads"))
  assert.match(clash,/same IR signature.*select\(dev.kjs.jsinfer\)/i)
  pass("overloads","same erased IR signature despite distinct @JsName")
  const published = success(await compile("public-dts","Export",{link:true}))
  assert.equal(published.api.expose().meta.rank,3)
  assert.match(published.nativeTypes,/function expose\(\): jsinfer/)
  assert.doesNotMatch(published.dts,/jsinfer|row_[a-f0-9]{24}/)
  assert.match(published.dts,/function expose\(\): \{ meta: \{ rank: number \}; name: string \}/)
  pass("public-dts","native jsinfer replaced by the nested public result")
}
