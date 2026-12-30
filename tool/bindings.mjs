import { createHash } from "node:crypto"
import { readFileSync, realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { relative, sep } from "node:path"
import ts from "typescript"
import { packageName } from "../lib/bindings.js"
import { bindingInput, bindingType } from "./infer.mjs"
import { node } from "./type-ir.mjs"
import { pluginSymbol } from "./symbols.mjs"
import { verifyInvocation } from "./klib.mjs"
import { projectedName } from "./module-names.mjs"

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

// Keep source, entry points and plugin policy local to this invocation. A producer
// only contributes the ordinary portable invoke contract to a KLIB.
const projections = new WeakMap()
const parameterSites = new WeakMap()
export function bindingLocations(symbol) {
  return parameterSites.get(symbol) ?? []
}

// DSL scopes are data in the local lowering table. Neither the adapters nor
// their symbols are restored from arbitrary producer KLIBs.
function checkVariables(type,variables) {
  if (!Array.isArray(type)) throw Error("Invalid DSL type")
  if (type[0]==="param" && !variables.some(v=>v[1]===type[1]))
    throw Error("Unbound DSL type variable "+type[1])
  for (const part of type.slice(2)) checkVariables(part,variables)
}
function typeParameters(items,owner=[]) {
  const used=new Set(owner.map(p=>p[1]))
  return items.map(item=>{
    const {name,bound}=typeof item==="string"?{name:item}:item
    if (typeof name!=="string" || !identifier.test(name) || used.has(name) || bound && !Array.isArray(bound))
      throw Error("Invalid DSL type variable "+name)
    if(bound)checkVariables(bound,[])
    used.add(name)
    return node("param",name,...bound?[bound]:[])
  })
}
function virtualScopes(spec,symbol,packageName) {
  if (!qualified.test(spec.adapter)||spec.writer && !qualified.test(spec.writer) ||
      spec.declarations!=null || spec.aliases!=null) throw Error("Invalid virtual DSL for "+symbol.export)
  const scopes=[],names=new Set(), exposed=[]
  let result
  for (const scope of spec.scopes) {
    const {name,base,parameters=[],members=[],nestedIn=""}=scope
    const path=nestedIn?nestedIn+"."+name:name
    const variables=typeParameters(parameters)
    if (!identifier.test(name)||names.has(path)||!qualified.test(base)||
        (nestedIn && (!names.has(nestedIn) || scope.exported)) || scope.object && parameters.length)
      throw Error("Invalid DSL scope "+path)
    names.add(path)
    const root=path.split(".")[0]
    if(scope.exported)exposed.push(name)
    const full=(exposed.includes(root)?symbol.module:packageName)+"."+path
    if(!nestedIn && name===spec.result)result=full
    const seen=new Set()
    const entries=members.map(({name,returns,parameters,adapter,setter,key,generics=[]})=>{
      const methodVars=typeParameters(generics,variables)
      if (!parameters && methodVars.length) throw Error("Generic DSL property "+name)
      if (setter!==undefined && (!adapter || parameters || !qualified.test(setter))) throw Error("Invalid DSL setter "+name)
      const available=[...variables,...methodVars]
      checkVariables(returns,available)
      const identity=adapter===undefined
      if (!identifier.test(name)||seen.has(name)||!Array.isArray(returns) ||
          (!identity && !qualified.test(adapter)) || identity && (parameters||key!=null) ||
          key!=null && typeof key!=="string") throw Error("Invalid DSL member "+full+"."+name)
      seen.add(name)
      const args=new Set()
      return node(parameters?"method":"property",name,
        node("delegate",adapter??"",...key==null?[]:[node("key",key)]),returns,
        ...setter?[node("setter",setter)]:[],
        ...methodVars.length?[node("generics","",...methodVars)]:[],
        ...(parameters??[]).map(p=>{
          if(!identifier.test(p.name)||args.has(p.name)||!Array.isArray(p.type))throw Error("Invalid DSL argument "+name)
          args.add(p.name)
          checkVariables(p.type,available)
          return node("required",p.name,p.type)
        }))
    })
    const factories=[]
    if (scope.sam) {
      const {type,factory,preserveAnnotation}=scope.sam
      if(!qualified.test(type)||!qualified.test(factory)||preserveAnnotation && !qualified.test(preserveAnnotation))
        throw Error("Invalid SAM factory on "+name)
      factories.push(node("sam",type,node("factory",factory),node("preserve",preserveAnnotation??"")))
    }
    scopes.push(node("scope",full,node("base",base,...factories),node("variables",nestedIn,...variables),
      node("value",scope.object?symbol.module+"."+symbol.export:"",
        ...(scope.returnsSelf??[]).map(name=>{
          if(!identifier.test(name)) throw Error("Invalid fluent member "+name)
          return node("self",name)
        })),...entries))
  }
  if(!result)throw Error("Missing result scope for "+symbol.export)
  return {...spec,packageName,scopes,exposed,result,operations:new Map()}
}
function projection(plugin,symbol) {
  if (!plugin.projectDsl) return
  const packageName="dev.kjs.dsl.p"+digest([plugin.name,symbol.module])
  const spec=sync(plugin.projectDsl(symbol,{packageName,kotlin(name,...args) {
    if(!projectedName(name))throw Error("Invalid Kotlin projection type "+name)
    return node("kotlin",name,...args)
  }}),"projectDsl")
  if (!spec) return
  if (spec.scopes) return virtualScopes(spec,symbol,packageName)
  if (!identifier.test(spec.adapter) || !identifier.test(spec.result) || typeof spec.declarations!=="string")
    throw Error("Invalid DSL projection on "+symbol.export)
  for (const [name,type] of Object.entries(spec.aliases??{}))
    if (!identifier.test(name)||!identifier.test(type)) throw Error("Invalid DSL companion "+name)
  return {...spec,packageName,adapter:packageName+"."+spec.adapter,result:packageName+"."+spec.result,
    operations:new Map()}
}

function invocation(plugin, request, dsl, locate) {
  const rule = Object.hasOwn(plugin.lowerings ?? {},request.operation) && plugin.lowerings[request.operation]
  if (!rule) throw Error("Unknown lowering "+plugin.name+"."+request.operation)
  const generics=(request.generics ?? []).map(({name,bound})=>node("generic",name,...(bound?[bound]:[])))
  const keys=[]
  let operation=plugin.name+":"+request.operation
  const parameters=[...request.parameters]
  if(dsl) {
    operation+="_"+digest([dsl.adapter,dsl.result])
    const result=dsl.scopes?.find(s=>s[1]===dsl.result)
    if (result?.[3].slice(2).some(p=>!generics.some(g=>g[1]===p[1])))
      throw Error("Unbound DSL result variable for "+operation)
    parameters.push(...dsl.parameters??[])
    const writes=[...dsl.scopes??[]]
    if (dsl.writer) writes.push(node("writer",dsl.writer))
    for (const [type,factory] of Object.entries(dsl.samFactories??{})) {
      if (!qualified.test(type)||!qualified.test(factory))throw Error("Invalid shared SAM factory for "+type)
      writes.push(node("sam",type,node("factory",factory)))
    }
    for(const {name,value,change,coerce} of dsl.writes??[]) {
      const prop=parameters.find(p=>p.name===value)
      const listener=parameters.find(p=>p.name===change)
      const event=listener?.type?.[0]==="nullable"?listener.type[2]:listener?.type
      if (!prop || !listener?.optional || event?.[0]!=="function" || event.length!==4 ||
          !identifier.test(name) || parameters.some(p=>p.name===name))
        throw Error("Invalid write-back for "+operation+"."+name)
      parameters.push({name,type:prop.type,optional:true})
      if (coerce && (!dsl.writer || !qualified.test(coerce.target) || !qualified.test(coerce.writer)))
        throw Error("Invalid write-back conversion for "+operation+"."+name)
      writes.push(node("write",name,node("value",value),node("change",change),
        ...coerce?[node("coerce",coerce.target,node("writer",coerce.writer))]:[]))
    }
    if (dsl.inputBox) {
      const {type,factory,omitted}=dsl.inputBox
      if (!qualified.test(type)||!qualified.test(factory)||omitted!==undefined&&!qualified.test(omitted))
        throw Error("Invalid DSL input box for "+operation)
      writes.push(node("box",type,node("factory",factory),...(omitted?[node("omitted",omitted)]:[])))
    }
    if (dsl.content) {
      const {members=[],body}=dsl.content
      const inputs=new Set(parameters.map(p=>p.name)), seen=new Set()
      if (!dsl.trailing || body!==undefined && !inputs.has(body)) throw Error("Invalid content input for "+operation)
      const provisions=members.map(({scope,method,parameter})=>{
        const owner=dsl.scopes?.find(s=>s[1].split(".").at(-1)===scope)
        const member=owner?.slice(5).find(m=>m[0]==="method"&&m[1]===method)
        const key=scope+"."+method
        if (!member || seen.has(key) || !inputs.has(parameter)) throw Error("Invalid content member "+key+" for "+operation)
        seen.add(key)
        return node("provides",parameter,node("scope",owner[1]),node("method",method))
      })
      writes.push(node("content",dsl.trailing.name,node("body",body??""),...provisions))
    }
    if (dsl.trailing) parameters.push(dsl.trailing)
    dsl.operations.set(operation,node("lowering",operation,node("adapter",dsl.adapter,...writes),...callbacks(rule)))
  }
  const params = parameters.map(({name,type,optional,key,source})=>{
    if (source) locate(operation,name,source)
    if (key!==undefined && key!==name) keys.push(node("key",name,node("property",key)))
    if (typeof name!=="string" || !identifier.test(name) || !Array.isArray(type)) throw Error("Invalid invoke parameter "+name)
    return node(optional?"optional":"required",name,type)
  })
  return verifyInvocation(node("invoke",operation,
    node("context",rule.context ?? ""),node("result",dsl?.result ?? rule.result ?? "kotlin.Unit"),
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
export function bindNpmExport(plugins, record, program, symbol, exported, inputs, moduleExports) {
  if (!record.value || !plugins.some(p=>p.loadExport)) return record
  const declaration=symbol.valueDeclaration ?? symbol.declarations?.[0]
  if (!declaration) return record
  const file=declaration.getSourceFile()
  const checker=program.getTypeChecker()
  const ctx={ts,program,checker,declaration,symbol,exported,
    type:checker.getTypeOfSymbolAtLocation(symbol,declaration),
    file:file.fileName,source:file.text,options:program.getCompilerOptions(),
    project:bindingType,projectInput:bindingInput,watchFile(path){ inputs.push(realpathSync(path)) }}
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
  const result=bindValue(plugins, record, {valueType:row,metadata:data.metadata}, ctx, record.declarationId)
  // Check every real export, even if the consumer requests only the owner.
  for (const dsl of projections.get(result)??[]) {
    for (const name of [...dsl.exposed??[], ...Object.keys(dsl.aliases??{})])
      if (moduleExports?.has(name)) throw Error("Duplicate DSL export "+record.module+"."+name)
  }
  return result
}

function bindValue(plugins,descriptor,loaded,ctx,owner) {
  const {origin}=descriptor
  let symbol = {...loaded,...descriptor}
  for (const plugin of plugins) symbol = sync(plugin.transform?.(symbol,ctx),"transform") ?? symbol
  const invocations = []
  const sites = []
  function locate(operation,member,{offset,identifier}) {
    if (!Number.isSafeInteger(offset) || offset<0 || typeof identifier!=="string" || !identifier ||
        !ctx.source.startsWith(identifier,offset)) throw Error("Invalid parameter source for "+member)
    const start=ctx.source.slice(0,offset).replace(/\r\n?/g,"\n").length
    sites.push({name:descriptor.export,operation,member,file:ctx.file,identifier,offset:start})
  }
  let exclusive=false
  const projected=[]
  for (const plugin of plugins) {
    const binding = sync(plugin.generate?.(symbol,ctx),"generate")
    if (!binding) continue
    const dsl=projection(plugin,symbol)
    if (dsl) projected.push(dsl)
    if (binding.invoke) {
      // Legacy providers claim exclusive ownership. Cooperating providers
      // offer candidates for normal K2 overload resolution.
      exclusive=true
      invocations.push(invocation(plugin,binding.invoke,dsl,locate))
    }
    for (const request of binding?.overloads ?? []) invocations.push(invocation(plugin,request,dsl,locate))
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
  const result={...symbol,...descriptor,view,valueType:row,value:{kind:"plugin",view,containers:[]},bindings:invocations}
  if(projected.length) projections.set(result,projected)
  if(sites.length) parameterSites.set(result,sites)
  return result
}

export function bindModules(p,api,idea) {
  const {plugins,entries} = p.imports
  if (!plugins.length) return api
  if (!p.tools.projection || !p.tools.platforms.includes("kotlin"))
    throw Error("kjs binding plugins require the Kotlin standard library and the kjs compiler plugin")
  api.exportPlugins=plugins.filter(p=>p.projectExports)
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
    const ctx = {file,ts,source:(idea?p.bindingBuffers?.get(file):undefined)??readFileSync(file,"utf8"),options:api.context.options,project:bindingType,
      watchFile(path) { api.inputs.push(realpathSync(path)) }}
    const loaded = sync(entry.loader.load(ctx),"load")
    if (!loaded?.exports || typeof loaded.exports!=="object") throw Error("Missing binding exports for "+file)
    const exports = Object.keys(loaded.exports)
    if (idea) api.completions[entry.pkg] = [...exports]
    const lines = ["@file:JsModule("+JSON.stringify(entry.module)+")","package "+entry.kotlin,""]
    const available=new Set(exports)
    const requested=new Set()
    for (const name of entry.exports ?? exports) {
      if (available.has(name)) { requested.add(name); continue }
      const owners=new Set(plugins.map(p=>p.dslOwner?.(name,{module:entry.pkg,exports:available})).filter(n=>available.has(n)))
      if(owners.size>1) throw Error("Ambiguous DSL companion "+name)
      requested.add([...owners][0]??name)
    }
    for (const name of requested) {
      if (!identifier.test(name) || !Object.hasOwn(loaded.exports,name)) {
        if (idea) continue
        const site = entry.sites.get(name)
        const message = "No value export '"+name+"' in "+entry.pkg
        throw Object.assign(Error(site.file+":"+site.line+":"+site.column+": error: "+message),{location:{...site,message}})
      }
      const origin = relative(p.root,file).split(sep).join("/")+"#"+name
      const descriptor = pluginSymbol(entry,name,origin,p.manifestData.name ?? p.module)
      const symbol=bindValue(plugins,descriptor,loaded.exports[name],ctx,p.module)
      for (const spec of projections.get(symbol)??[]) for (const field of spec.exposed??[])
        if (available.has(field)) throw Error("Duplicate DSL export "+entry.pkg+"."+field)
      symbols.push(symbol)
      const {view}=symbol
      lines.push("external val "+packageName(name)+': @dev.kjs.JsView("'+view+'") dev.kjs.jsinfer')
    }
    api.npm.set(entry.alias,lines.join("\n")+"\n")
  }
  const bound=[...(api.symbols ?? []).filter(s=>s.value?.kind==="plugin"),...symbols]
  const sources=new Map(), operations=new Map(), companions=new Set(), scopes=new Map()
  function append(pkg,line) {
    if(!sources.has(pkg)) sources.set(pkg,new Set())
    sources.get(pkg).add(line)
  }
  for (const s of bound) {
    views.set(s.view,node("projection",s.view,s.valueType,...s.bindings))
    for (const spec of projections.get(s)??[]) {
      for (const item of spec.imports??[]) {
        if (!qualified.test(item)) throw Error("Invalid DSL import "+item)
        append(spec.packageName,"import "+item)
      }
      if (spec.declarations) append(spec.packageName,spec.declarations)
      for (const scope of spec.scopes??[]) {
        const key=scope[1],previous=scopes.get(key)
        if(previous && previous!==digest(scope)) throw Error("Conflicting DSL scopes for "+key)
        scopes.set(key,digest(scope))
      }
      for (const [op,lowering] of spec.operations) {
        const previous=operations.get(op)
        if(previous && digest(previous)!==digest(lowering)) throw Error("Conflicting DSL lowering for "+op)
        operations.set(op,lowering)
      }
      for (const name of spec.exposed??[]) {
        const key=s.module+"."+name
        if(companions.has(key))
          throw Error("Duplicate DSL export "+key)
        companions.add(key)
        if(idea && !api.completions[s.module]?.includes(name)) api.completions[s.module]?.push(name)
      }
      for (const [name,type] of Object.entries(spec.aliases??{})) {
        const key=s.module+"."+name
        if (companions.has(key)) throw Error("Duplicate DSL companion "+key)
        companions.add(key)
        const pkg=p.imports.entries.find(e=>e.alias===s.alias)?.kotlin
        if (pkg) append(pkg,"typealias "+packageName(name)+" = "+spec.packageName+"."+type)
        if (idea && !api.completions[s.module]?.includes(name)) api.completions[s.module]?.push(name)
      }
    }
  }
  for(const [pkg,lines] of sources) files.push("package "+pkg+"\n\n"+[...lines].sort((a,b)=>Number(b.startsWith("import "))-Number(a.startsWith("import "))).join("\n")+"\n")
  descriptors.push(...operations.values())
  api.context = {...api.context,bindings:[...descriptors,...views.values()]}
  api.bindingSources = files
  api.symbols = [...(api.symbols ?? []),...symbols]
  api.bindings = bound
  api.empty = false
  return api
}
