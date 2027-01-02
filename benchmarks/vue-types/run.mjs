import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { delimiter, join, normalize, resolve } from "node:path"
import { rolldown } from "rolldown"
import ts from "typescript"
import { provision } from "../../lib/toolchain.js"
import { compilePlugin } from "../../lib/kotlin.js"
import { generate } from "../../tool/api.mjs"
import { projectAt } from "../../tool/project.mjs"
import { typeContext } from "../../tool/typescript.mjs"
import { createInference } from "../../tool/infer.mjs"
import { node, version, encodeTree } from "../../tool/type-ir.mjs"
import { checkerCall } from "../../tool/type-wire.mjs"
import { typeCases } from "./samples.mjs"
import { calls } from "./calls.mjs"
import { keyCases } from "./keys.mjs"

const root = resolve(import.meta.dirname, "../..")
const work = join(root, ".kjs/vue-study")
mkdirSync(work, {recursive: true})
const read = file => readFileSync(file, "utf8")
const write = (name, data) => writeFileSync(join(work, name), typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n")
const p = projectAt(join(root, "examples/type-system"))
const context = { ...typeContext(p), npm: { vue: { package: "vue" } } }
const vuePackage = JSON.parse(read(join(root, "node_modules/vue/package.json")))
const base = p.src
const input = join(base, "__kjs_vue_probe__.ts")
const opts = { ...context.options, noEmit: true }
function checkedFile(code) {
  const host = ts.createCompilerHost(opts)
  const program = ts.createProgram([input], opts, {
    ...host, getSourceFile: (f,...args) => normalize(f) === input ?
      ts.createSourceFile(f, code, ts.ScriptTarget.Latest, true) : host.getSourceFile(f, ...args)
  })
  const file = program.getSourceFile(input)
  const errors = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]
  const messages = errors.map(d => "TS" + d.code + " " + (code.split("\n")[file.getLineAndCharacterOfPosition(d.start).line]) +
    " " + ts.flattenDiagnosticMessageText(d.messageText, " "))
  if (errors.length) throw new Error(messages.join("\n").slice(0,3000))
  return {file, checker: program.getTypeChecker()}
}

async function catalog() {
  const { file, checker } = checkedFile('import * as V from "vue"')
  const mod = checker.getSymbolAtLocation(file.statements[0].moduleSpecifier)
  const bundler = await rolldown({ input: join(root, "node_modules/vue", vuePackage.exports["."].import.default),
    platform: "browser", logLevel: "silent" })
  const browser = new Set()
  try {
    const output = await bundler.generate({ format: "es" })
    for (const name of output.output.find(chunk => chunk.isEntry).exports) browser.add(name)
  } finally { await bundler.close() }
  const api = generate(join(base, "__empty.ts"), context.npm, {vite:true, empty:true, context})
  const stub = api.npm.get("vue").split("\n")
  const entries = checker.getExportsOfModule(mod).map(ex => {
    const s = ex.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(ex) : ex
    const d = s.declarations?.[0]
    const type = !!(s.flags & ts.SymbolFlags.Type)
    const value = !checker.getTypeOnlyAliasDeclaration(ex) && !!(s.flags & ts.SymbolFlags.Value)
    const t = checker.getTypeOfSymbolAtLocation(ex, file)
    const sigs = value ? t.getCallSignatures() : []
    const params = type ? d?.typeParameters ?? [] : []
    const definition = stub.find(line => line.startsWith("external val `"+ex.name+"`: "))
    return { name:ex.name, value, type, browser:browser.has(ex.name),
      params:params.length, requires:params.filter(param => !param.default).length,
      kind:ts.SyntaxKind[d.kind], source:d.getSourceFile().fileName.split("node_modules/").at(-1),
      location:d.getSourceFile().getLineAndCharacterOfPosition(d.getStart()).line+1,
      calls:sigs.length, generic:sigs.filter(s=>s.typeParameters?.length).length,
      ctor:value?t.getConstructSignatures().length:0,
      signatures:sigs.map(sig=>checker.signatureToString(sig,file,ts.TypeFormatFlags.NoTruncation)),
      stub:definition?.split(": ")[1] }
  }).sort((a,b)=>a.name.localeCompare(b.name,"en"))
  const extras = [...browser].filter(n=>!entries.some(e=>e.value && e.name===n)).sort()
  return {entries, extras, api}
}

function measure(group, header, samples) {
  const sources = new Map()
  function findInputs([kind,name,...parts]) {
    if (kind === "fixture") sources.set(name, parts[0][1])
    parts.forEach(findInputs)
  }
  for(const c of samples) c.args.forEach(findInputs)
  if (sources.size) header += '\nimport type * as V from "vue"\nexport declare const fixtures: {\n' +
    [...sources].map(([name,type])=>name+": "+type).join("\n") + "\n}\n"
  // Give the Kotlin probe precisely the same declared producers as fir.mjs.
  // Their types may be used for identity checks even if the corresponding
  // view looks opaque. The TS oracle below keeps using the fixture values.
  if (version !== "kjs-ts-2" && sources.size) header += [...sources].map(([key,type])=>
    "export declare function sample_"+key+"(): "+type).join("\n")+"\n"
  checkedFile(header)
  const compiler = createInference(header, base, group==="publicTypes" ?
    {...context,npm:{vue:{package:"vue",exports:[]}}} : context)
  try {
    const plan = compiler.plan()
    const byName = new Map(plan.slice(3).map(b=>[b[1],b]))
    function reenter([kind, name, ...parts]) {
      if (kind === "deferred" || (kind === "record" && name)) return node("shape", name)
      return node(kind,name,...parts.map(reenter))
    }
    function resolveInput(tree, c, kotlin) {
      const [kind,name,...parts] = tree
      if (kind === "fixture") {
        c.fixture = true
        // Deliberately opaque: only the TS checker knows this expression.
        const id = "Fixture_" + name
        compiler.rows.set(id,{origin:"api.fixtures."+name, prefix:[]})
        if (kotlin && byName.has("sample_"+name))return node("producer","sample_"+name,node("args"),node("shape",id))
        return node("shape",id)
      }
      if (kind === "from") {
        c.chained = true
        const response = checkerCall(compiler,{name:"vue."+name,args:parts.map(t=>resolveInput(t,c,false))})
        if(response[0]==="error") throw Error("Bad input "+name+" for "+c.name+": "+response[1])
        if(kotlin) return node("producer","vue."+name,node("args","",...parts.map(t=>resolveInput(t,c,true))),response)
        return reenter(response)
      }
      return node(kind,name,...parts.map(t=>resolveInput(t,c,kotlin)))
    }
    const cases = samples.map((c,i) => {
      const {fn,args} = c
      assert.ok(byName.has(fn), "missing IR " + fn)
      let answer
      try { answer = checkerCall(compiler, { name:fn, args:args.map(t=>resolveInput(t,c,false)) }) }
      catch (error) { throw new Error(fn + " " + error.message, {cause:error}) }
      return node("probe", i, node("input", fn, ...args.map(t=>resolveInput(t,c,true))), answer)
    })
    write(group + ".ir", encodeTree(node("batch", version, plan, ...cases)))
    return samples.map(({fn, ...sample}) => ({ ...sample, fn, fixed:byName.get(fn).slice(2).some(s=>s[5]?.[0]==="fixed") }))
  } finally { compiler.dispose() }
}

async function jvm(batches) {
  const host = await provision()
  const model = join(root,"lib/kjs-kmr.jar")
  const tools = {...host,compiler:[...host.compiler,model]}
  const folder = join(root, "compiler/fir")
  const src = [...readdirSync(folder).filter(n=>n.endsWith(".kt")).sort().map(f=>join(folder,f)), join(import.meta.dirname,"Probe.kt")]
  const key = createHash("sha256").update(tools.kotlinVersion).update(readFileSync(model))
  for(const file of src) key.update(read(file))
  const classes = join(work, "jvm-" + key.digest("hex").slice(0,16))
  if (!existsSync(join(classes,"dev/kjs/query/ProbeKt.class"))) await compilePlugin(src,classes,tools)
  const result = spawnSync(tools.java, ["-cp", [...tools.compiler, classes].join(delimiter), "dev.kjs.query.ProbeKt",
    ...Object.keys(batches).map(g=>join(work,g+".ir"))], {stdio:"inherit"})
  if (result.error) throw result.error
  assert.equal(result.status,0)
  for (const [group,samples] of Object.entries(batches)) {
    const rows = read(join(work,group+".ir.tsv")).trimEnd().split("\n")
    assert.equal(rows.length,samples.length)
    for (const [i,line] of rows.entries()) {
      const [idx,raw,rawReason,rawType,actual,reason,view,oracle,diagnosis,tsView] = line.split("\t")
      assert.equal(Number(idx),i)
      Object.assign(samples[i],{raw,rawReason,rawType,actual,reason,view,oracle,diagnosis,tsView})
    }
    write(group+".json",samples)
  }
}

const {entries,extras,api} = await catalog()
write("catalog.json",{ vue:vuePackage.version,ts:ts.version,entries,extras })
const types=typeCases(entries)
const typeHeader=['import type * as V from "vue"',...types.map(c=>`export declare function ${c.fn}(): ${c.expr}`)].join("\n")
const batches = {types:measure("types",typeHeader,types)}
// Preserve the original import-only measurement. In production an npm
// namespace also gives the solver a public name for a late member request.
// Only change that one variable, without binding extra functions.
batches.publicTypes=measure("publicTypes",typeHeader+'\nexport * as vue from "vue"',types.filter(t=>t.scope==="type"))
assert.deepEqual(calls.filter(c=>c.scope==="call").map(c=>c.name).sort(),entries.filter(e=>e.calls).map(e=>e.name).sort())
batches.calls=measure("calls",api.header,calls)
await jvm(batches)
const {samples,header} = keyCases(batches.types,checkedFile)
batches.remap = measure("remap",header,samples)
await jvm({remap:batches.remap})
for(const [group,samples] of Object.entries(batches)) {
  console.log(group,samples.length)
  for(const scope of new Set(samples.map(e=>e.scope))){
    const rows = samples.filter(e=>e.scope===scope)
    console.log(scope,rows.length,Object.fromEntries(Object.entries(Object.groupBy(rows,
      s=>s.raw+"/"+s.actual+"/"+s.oracle)).map(([k,v])=>[k,v.length])))
  }
}
