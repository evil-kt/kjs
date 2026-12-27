import { createHash } from "node:crypto"
import { readFileSync, realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { relative, sep } from "node:path"
import ts from "typescript"
import { packageName } from "../lib/bindings.js"
import { bindingType } from "./infer.mjs"
import { node } from "./type-ir.mjs"
import { pluginSymbol } from "./symbols.mjs"
import { verifyInvocation } from "./klib.mjs"

const require = createRequire(import.meta.url)
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0,24)
const identifier = /^[a-zA-Z_]\w*$/
const qualified = /^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)+$/
function sync(value, phase) {
  if (value?.then) throw Error("Asynchronous kjs hook is not supported: "+phase)
  return value
}

// Read manifests during discovery. Load code only in the project analysis /
// compilation process, never while installing, inspecting or prefetching.
export function bindingPlugins(p) {
  const plugins = []
  const names = new Map()
  for (const pkg of p.tools.packages) for (const path of pkg.plugins ?? []) {
    const owner=pkg.name+"@"+pkg.version+" ("+path+")"
    let plugin
    try { plugin=require(path).default }
    catch(error){ throw Error("Cannot load kjs plugin "+owner+": "+error.message,{cause:error}) }
    if (!plugin || typeof plugin.name!=="string" || !/^[\w.-]+$/.test(plugin.name))
      throw Error("Missing or duplicate kjs plugin name in "+owner)
    if (names.has(plugin.name)) throw Error("Duplicate kjs plugin name "+plugin.name+" in "+names.get(plugin.name)+" and "+owner)
    names.set(plugin.name,owner)
    plugins.push(plugin)
  }
  // Keep ownership on this environment, never on the shared module object.
  p.bindingOrigins=names
  return plugins
}

export function resolveBindingSource(p,plugins,specifier,resolved) {
  const matches = []
  for (const plugin of plugins) {
    const id = sync(plugin.resolveId?.({specifier,root:p.root,roots:p.roots,environment:p.name,resolved}),"resolveId")
    if (!id) continue
    const file = realpathSync(typeof id==="string"?id:id.file)
    const runtime=typeof id==="object" ? id.runtime : undefined
    if (runtime!==undefined && (!/^virtual:[\w./@-]+$/.test(runtime) || /^virtual:(kjs-|kotlin)/.test(runtime)))
      throw Error("Invalid plugin virtual module "+runtime)
    if (!p.roots.some(root=>file.startsWith(realpathSync(root)+sep))) throw Error("Binding outside source roots: "+file)
    matches.push({file,plugin,runtime})
  }
  if (matches.length > 1) throw Error("Multiple kjs plugins for "+specifier+": "+
    matches.map(({plugin})=>p.bindingOrigins?.get(plugin.name) ?? plugin.name).join(", "))
  return matches[0]
}

function invocation(plugin, request) {
  const rule = Object.hasOwn(plugin.lowerings ?? {},request.operation) && plugin.lowerings[request.operation]
  if (!rule) throw Error("Unknown lowering "+plugin.name+"."+request.operation)
  const generics=(request.generics ?? []).map(({name,bound})=>node("generic",name,...(bound?[bound]:[])))
  const keys=[]
  const params = request.parameters.map(({name,type,optional,key})=>{
    if (key!==undefined && key!==name) keys.push(node("key",name,node("property",key)))
    if (typeof name!=="string" || !identifier.test(name) || !Array.isArray(type)) throw Error("Invalid invoke parameter "+name)
    return node(optional?"optional":"required",name,type)
  })
  return verifyInvocation(node("invoke",plugin.name+":"+request.operation,
    node("context",rule.context ?? ""),node("result",rule.result ?? "kotlin.Unit"),
    ...(generics.length ? [node("generics","",...generics)] : []),
    ...(keys.length ? [node("keys","",...keys)] : []),...params))
}

// Only the selected local adapter can own a task or claim to handle errors.
// Do not serialize executable hooks or these guarantees in a producer KLIB.
function callbacks(rule) {
  if (rule.callbacks===undefined) return []
  if (!rule.callbacks || typeof rule.callbacks!=="object" || Array.isArray(rule.callbacks))
    throw Error("Invalid callback policies for "+rule.adapter)
  const flag = value => value===undefined ? "unknown" : String(value)
  return Object.entries(rule.callbacks).map(([name,policy])=>{
    if (!(identifier.test(name) || name==="*") || !policy || typeof policy!=="object" ||
        Object.keys(policy).some(key=>!["scope","waits","handlesRejection"].includes(key)) ||
        ![undefined,"context","caller"].includes(policy.scope) ||
        policy.scope==="context" && !rule.context ||
        [policy.waits,policy.handlesRejection].some(v=>v!==undefined && typeof v!=="boolean"))
      throw Error("Invalid callback policy for "+rule.adapter+"."+name)
    return node("callback",name,node("scope",policy.scope??"unknown"),
      node("waits",flag(policy.waits)),node("handlesRejection",flag(policy.handlesRejection)))
  })
}

// A provider recognizes the resolved declaration. Only portable data crosses
// into the existing transform/generate chain, never a checker or a Symbol.
export function bindNpmExport(plugins, record, program, symbol, exported, inputs) {
  if (!record.value || !plugins.some(p=>p.loadExport)) return record
  const declaration=symbol.valueDeclaration ?? symbol.declarations?.[0]
  if (!declaration) return record
  const file=declaration.getSourceFile()
  const checker=program.getTypeChecker()
  const ctx={ts,program,checker,declaration,symbol,exported,
    type:checker.getTypeOfSymbolAtLocation(symbol,declaration),
    file:file.fileName,source:file.text,options:program.getCompilerOptions(),
    project:bindingType,watchFile(path){ inputs.push(realpathSync(path)) }}
  const hits=[]
  for (const plugin of plugins) {
    const data=sync(plugin.loadExport?.(record,ctx),"loadExport")
    if (data) hits.push({plugin,data})
  }
  if (!hits.length) return record
  if (hits.length>1) throw Error("Multiple kjs export providers for "+record.module+"."+record.export+": "+
    hits.map(hit=>hit.plugin.name).join(", "))
  const data=hits[0].data
  const row=data.valueType ?? bindingType(checker,ctx.type)
  return bindValue(plugins, record, {valueType:row,metadata:data.metadata}, ctx, record.declarationId)
}

function bindValue(plugins,descriptor,loaded,ctx,owner) {
  const {origin}=descriptor
  let symbol = {...loaded,...descriptor}
  for (const plugin of plugins) symbol = sync(plugin.transform?.(symbol,ctx),"transform") ?? symbol
  const invocations = []
  let exclusive=false
  for (const plugin of plugins) {
    const binding = sync(plugin.generate?.(symbol,ctx),"generate")
    if (binding?.invoke) {
      // Legacy providers claim exclusive ownership. Cooperating providers
      // offer candidates for normal K2 overload resolution.
      exclusive=true
      invocations.push(invocation(plugin,binding.invoke))
    }
    for (const request of binding?.overloads ?? []) invocations.push(invocation(plugin,request))
  }
  if (invocations.length>1 && exclusive) throw Error("Ambiguous invoke for "+origin+": "+invocations.map(i=>i[1]).join(", "))
  const signatures = invocations.map(t=>JSON.stringify(t.slice(4).filter(p=>p[0]!=="keys")))
  if (new Set(signatures).size!==signatures.length) throw Error("Ambiguous invoke signatures for "+origin)
  const row = symbol.valueType ?? node("record")
  if (row[0] !== "record" || row[1] !== "") throw Error("Expected a value record for "+origin)
  if (invocations.length && row.slice(2).some(prop=>prop[1]==="invoke"))
    throw Error("Existing invoke conflicts with a plugin for "+origin)
  // Intern by the *contract*, not the original component. The actual
  // receiver is always supplied by the Kotlin call expression.
  const view = "row_"+digest([owner,row,invocations])
  return {...symbol,...descriptor,view,valueType:row,value:{kind:"plugin",view,containers:[]},bindings:invocations}
}

export function bindModules(p,api,idea) {
  const {plugins,entries} = p.imports
  if (!plugins.length) return api
  if (!p.tools.projection || !p.tools.platforms.includes("kotlin"))
    throw Error("kjs binding plugins require the Kotlin standard library and the kjs compiler plugin")
  const views = new Map(), symbols = [], descriptors = [], files = []
  api.completions ??= {}
  for (const plugin of plugins) {
    for (const [op,rule] of Object.entries(plugin.lowerings ?? {})) {
      if (!identifier.test(op) || !qualified.test(rule.adapter) || (rule.context && !qualified.test(rule.context)) ||
          (rule.result && !qualified.test(rule.result))) throw Error("Invalid lowering for "+plugin.name+"."+op)
      descriptors.push(node("lowering",plugin.name+":"+op,node("adapter",rule.adapter),...callbacks(rule)))
    }
    if (plugin.kotlin) files.push(plugin.kotlin)
  }
  if (descriptors.length) files.push('package dev.kjs.bindings\ninternal fun newProps(): dynamic = js("Object.create(null)")\n')
  for (const entry of entries) {
    if (!entry.loader) continue
    const file = entry.source
    const ctx = {file,ts,source:readFileSync(file,"utf8"),options:api.context.options,project:bindingType,
      watchFile(path) { api.inputs.push(realpathSync(path)) }}
    const loaded = sync(entry.loader.load(ctx),"load")
    if (!loaded?.exports || typeof loaded.exports!=="object") throw Error("Missing binding exports for "+file)
    const exports = Object.keys(loaded.exports)
    if (idea) api.completions[entry.pkg] = exports
    const lines = ["@file:JsModule("+JSON.stringify(entry.module)+")","package "+entry.kotlin,""]
    for (const name of entry.exports ?? exports) {
      if (!identifier.test(name) || !Object.hasOwn(loaded.exports,name)) {
        if (idea) continue
        const site = entry.sites.get(name)
        const message = "No value export '"+name+"' in "+entry.pkg
        throw Object.assign(Error(site.file+":"+site.line+":"+site.column+": error: "+message),{location:{...site,message}})
      }
      const origin = relative(p.root,file).split(sep).join("/")+"#"+name
      const descriptor = pluginSymbol(entry,name,origin,p.manifestData.name ?? p.module)
      const symbol=bindValue(plugins,descriptor,loaded.exports[name],ctx,p.module)
      symbols.push(symbol)
      const {view}=symbol
      lines.push("external val "+packageName(name)+': @dev.kjs.JsView("'+view+'") dev.kjs.jsinfer')
    }
    api.npm.set(entry.alias,lines.join("\n")+"\n")
  }
  const bound=[...(api.symbols ?? []).filter(s=>s.value?.kind==="plugin"),...symbols]
  for (const s of bound) views.set(s.view,node("projection",s.view,s.valueType,...s.bindings))
  api.context = {...api.context,bindings:[...descriptors,...views.values()]}
  api.bindingSources = files
  api.symbols = [...(api.symbols ?? []),...symbols]
  api.bindings = bound
  api.empty = false
  return api
}
