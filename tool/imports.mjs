import { createHash } from "node:crypto"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { builtinModules, isBuiltin } from "node:module"
import { join, relative, sep, dirname, resolve, normalize } from "node:path"
import ts from "typescript"
import { globSync } from "tinyglobby"
import { locate } from "../lib/packages.js"
import { packageName } from "../lib/bindings.js"
import { moduleSegment as segment, validModulePath, validFilePackage } from "./module-names.mjs"
import { typeContext } from "./typescript.mjs"
import { importable, symbolLabel, symbolSpaces } from "./symbols.mjs"
import { dependencyAdvice } from "./dependency-advice.mjs"
import { embeddedSources } from "./embedded.mjs"
import { bindingPlugins, resolveBindingSource } from "./bindings.mjs"

const roots = new Set(["local","npm","node"])
const identifier = /^[A-Za-z_]\w*$/
export const kotlinName = name => identifier.test(name) ? packageName(name) : "`"+name+"`"

// Read only the Kotlin header. Do not treat text in file annotations, raw
// strings, nested comments or declarations as requests for an npm module.
// K2 still owns import resolution (aliases, ambiguity, stars and visibility).
function header(text, declarations=false) {
  const token = /\s+|\/\/[^\n\r]*|\/\*|"""[\s\S]*?(?:"""|$)|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`[^`\r\n]*`|[\p{L}\p{N}_]+|./uy
  const parts = []
  let offset = 0, depth = 0
  while (offset < text.length) {
    token.lastIndex = offset
    const match = token.exec(text)
    if (!match) break
    const word = match[0]
    offset = token.lastIndex
    if (/^\s|^\/\//.test(word)) continue
    if (word === "/*") {
      const comment = /\/\*|\*\//g
      comment.lastIndex = offset
      let nested = 1, marker
      while (nested && (marker=comment.exec(text))) nested += marker[0] === "/*" ? 1 : -1
      if (nested) break
      offset = comment.lastIndex
      continue
    }
    if (word === "(" || word === "[" || declarations && word==="{") depth++
    if (!depth) {
      if (!declarations && /^(?:fun|class|object|interface|val|var|typealias|\{)$/.test(word)) break
      parts.push({ word, offset:match.index })
    }
    if (word === ")" || word === "]" || declarations && word==="}") depth--
  }
  return parts
}

// Candidate classifier names only. The real FIR symbol and the linked TS
// declaration are both required before a cycle can be published.
export function kotlinClasses(files, virtual) {
  const classes=[]
  for (const file of files) {
    const source=virtual?.get(file)?.kotlin ?? readFileSync(file,"utf8")
    const tokens=header(source,true)
    const name=i=>tokens[i]?.word.replace(/^`|`$/g,"")
    const pkg=[]
    for(let i=0;i<tokens.length;i++) {
      if (name(i)==="package") {
        pkg.push(name(++i))
        while (name(i+1)===".") { i+=2; pkg.push(name(i)) }
      }
      if (name(i)!=="class" || name(i-1)===":" || !/^[A-Za-z_]\w*$/.test(name(i+1))) continue
      const pos=tokens[i+1].offset
      const lines=source.slice(0,pos).split(/\r?\n/)
      classes.push({name:name(i+1),fqn:[...pkg,name(i+1)].join("."),file,line:lines.length,column:lines.at(-1).length+1})
    }
  }
  return classes
}

export function kotlinPackage(text) {
  const tokens=header(text)
  let i=tokens.findIndex(t=>t.word==="package")
  if (i<0) return ""
  const parts=[tokens[++i]?.word]
  while(tokens[i+1]?.word==="." && tokens[i+2]) { i+=2; parts.push(tokens[i].word) }
  return parts.map(s=>s?.replace(/^`|`$/g,"")).join(".")
}

export function kotlinImports(text, file, globals) {
  const tokens = header(text)
  const result = []
  for (let i=0; i<tokens.length; i++) {
    if (tokens[i].word !== "import") continue
    const first = tokens[i+1]?.word
    const path = first?.startsWith("`") && (first.includes(".") || first.includes("/"))
    if (globals && first==="dev" && tokens[i+3]?.word==="kjs" && tokens[i+5]?.word==="globals") {
      const key=tokens[i+7]?.word
      if (key) globals.add(key.replace(/^`|`$/g,""))
    }
    if (!path && !roots.has(first)) continue
    i++
    const parts = path ? ["file",first.slice(1,-1)] : [first]
    while (tokens[i+1]?.word === "." && tokens[i+2]) {
      i+=2
      const word = tokens[i].word
      parts.push(word.startsWith("`") ? word.slice(1,-1) : word)
    }
    if (parts.length < 3) continue
    const name = parts.pop()
    const offset = tokens[i].offset
    const lines = text.slice(0,offset).split(/\r\n?|\n/)
    result.push({parts, name, file, line:lines.length, column:lines.at(-1).length+1})
  }
  return result
}

export function importError(site,message) {
  const {file,line,column} = site
  const error = new Error(file+":"+line+":"+column+": error: "+message)
  error.location = {file,line,column,message}
  return error
}

function localSource(p, parts, site) {
  const found = new Set()
  for (const root of p.roots) {
    const stem = join(root,...parts)
    for (const base of [stem,join(stem,"index")]) for (const ext of [".ts",".mts",".js",".mjs"]) {
      const path = base+ext
      if (!statSync(path,{throwIfNoEntry:false})?.isFile()) continue
      if (!realpathSync(path).startsWith(realpathSync(root)+sep)) throw importError(site,"Local import escapes source root: "+path)
      found.add(path)
    }
  }
  if (found.size !== 1) throw importError(site, found.size ?
    "Ambiguous local module "+parts.join(".")+": "+[...found].join(", ") :
    "Cannot find local JS/TS module "+parts.join("/")+" in "+p.roots.join(", "))
  return [...found][0]
}

export function dependencies(manifest) {
  return new Set(["dependencies","devDependencies","optionalDependencies","peerDependencies"]
    .flatMap(key => Object.keys(manifest[key] ?? {})))
}

export function runtimeExport(checker,symbol) {
  if (!identifier.test(symbol.name) || symbol.name==="default") return false
  if (!(symbol.flags & ts.SymbolFlags.Alias)) return !!(symbol.flags & ts.SymbolFlags.Value)
  return !checker.getTypeOnlyAliasDeclaration(symbol) && !!(checker.getAliasedSymbol(symbol).flags & ts.SymbolFlags.Value)
}

// Each host resolves its own aliases. A typechecked module and the module
// sent to Vite must refer to the same real source, including symlinks.
function mappedFile(p, name, site) {
  const {options}=typeContext(p)
  const matches=Object.keys(options.paths ?? {}).some(key=>{
    const star=key.indexOf("*")
    return star<0 ? name===key : name.startsWith(key.slice(0,star)) && name.endsWith(key.slice(star+1))
  })
  const mapped=matches && ts.resolveModuleName(name,site.file,options,ts.sys).resolvedModule
  let fromTs=mapped && !mapped.isExternalLibraryImport ? realpathSync(mapped.resolvedFileName) : undefined
  // TypeScript can return a declaration shim for an SFC, or skip the
  // unknown extension completely. Plugins need the physical source.
  if (matches && !/\.m?[jt]s$/.test(name)) {
    const keys=Object.keys(options.paths).filter(key=>{
      const [prefix,suffix]=key.split("*")
      return suffix===undefined ? name===key : name.startsWith(prefix) && name.endsWith(suffix)
    }).sort((a,b)=>(b===name?Infinity:b.indexOf("*"))-(a===name?Infinity:a.indexOf("*")))
    const key=keys[0]
    if (key) {
      const suffix=key.indexOf("*")<0 ? "" : name.slice(key.indexOf("*"),name.length-key.split("*")[1].length)
      const dir=options.baseUrl ?? options.pathsBasePath ?? (p.tsconfig?dirname(p.tsconfig):p.root)
      const target=options.paths[key].map(path=>resolve(dir,path.replace("*",()=>suffix)))
        .find(path=>statSync(path,{throwIfNoEntry:false})?.isFile())
      if (target) fromTs=realpathSync(target)
    }
  }
  const fromVite=p.aliases?.[name]
  if (fromVite && matches && fromVite!==fromTs) throw importError(site,
    "Conflicting module '"+name+"': Vite resolved "+fromVite+" but "+p.tsconfig+" resolved "+(fromTs ?? "no source"))
  const file=fromVite ?? fromTs
  if (file && !p.roots.some(root=>file.startsWith(realpathSync(root)+sep)))
    throw importError(site,"JS alias '"+name+"' resolves outside Kotlin source roots: "+file)
  return file
}

function resolveImport(p, parts, site, declared, plugins) {
  const [kind,...path] = parts
  const pkg = kind==="file" ? path[0] : parts.join(".")
  if (kind==="file" ? path.length!==1 || !validFilePackage(pkg) :
    !validModulePath(kind,path)) {
    throw importError(site,"Invalid JS module path: "+pkg)
  }
  // The TS boundary needs a unique, valid namespace even for an escaped
  // Kotlin package, two equal basenames or an existing configured alias.
  const alias = "kjs_"+kind+"_"+createHash("sha256").update(pkg).digest("hex").slice(0,16)
  if (Object.hasOwn(p.npm,alias)) throw importError(site,"Conflicting TypeScript namespace "+alias)
  const entry = {pkg, alias, kotlin:kind==="file"?kotlinName(pkg):parts.map(kotlinName).join("."), sites:new Map()}
  if (kind === "local" || kind === "file") {
    if (kind === "local") entry.source = localSource(p,path,site)
    else {
      const mapped = mappedFile(p,pkg,site)
      let resolved
      try { resolved = resolveBindingSource(p,plugins,pkg,mapped) }
      catch (e) { throw importError(site,e.message) }
      const script = /\.m?[jt]s$/.test(mapped ?? pkg)
      if (resolved) {
        if (mapped && mapped!==resolved.file) throw importError(site,"Conflicting binding plugin source "+resolved.file+" and alias "+mapped)
        entry.source = resolved.file
        entry.loader = resolved.plugin
        entry.runtime = resolved.runtime
      } else if (script && mapped) {
        entry.source = mapped
      } else if (script) {
        const files = p.roots.map(root=>join(root,pkg)).filter(f=>statSync(f,{throwIfNoEntry:false})?.isFile())
        if (files.length!==1 || !p.roots.some(root=>realpathSync(files[0]).startsWith(realpathSync(root)+sep)))
          throw importError(site,"Missing or ambiguous JS/TS module "+pkg)
        entry.source = files[0]
      } else throw importError(site,"No kjs plugin for "+pkg)
      if (!script && p.standalone && p.kind !== "klib" && p.kind !== "check")
        throw importError(site,"Plugin module "+pkg+" requires a Vite build")
    }
    if (entry.loader && p.kind==="klib") {
      const id = p.manifestData.name
      if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(id ?? "")) throw importError(site,"A KLIB module needs an npm package name")
      // The publisher exposes this subpath as an ESM runtime export.
      // Do not serialize an environment-specific Vite ID in a library.
      entry.module = id+"/"+pkg
    } else if (entry.runtime && !p.standalone) entry.module=entry.runtime
    else if (p.standalone) {
      entry.sidecar = p.module+"."+alias+".api."+(p.tools.compilerOptions.moduleKind==="es"?"mjs":"cjs")
      entry.module = "./"+entry.sidecar
    } else entry.module = "virtual:kjs-api/"+p.name+"/"+alias
  } else if (kind === "node") {
    entry.module = "node:"+path.join("/")
    if (!isBuiltin(entry.module)) throw importError(site,"Unknown Node module "+entry.module)
  } else {
    const id = path.slice(0,path[0].startsWith("@")?2:1).join("/")
    if (!declared.has(id)) throw importError(site,"Declare "+id+" in package.json before importing it in Kotlin")
    if (p.config.dependencies && !p.config.dependencies.includes(id))
      throw importError(site,id+" is excluded by dependencies in Kotlin environment "+p.name)
    entry.module = path.join("/")
  }
  return entry
}

export function discoverImports(p, kotlin, scripts, { additions, idea, embeddedKotlin } = {}, plugins = bindingPlugins(p)) {
  const advice = new Map()
  const declared = dependencies(p.manifestData)
  const modules = new Map(), globals=new Set()
  const embedded = idea && embeddedKotlin ? embeddedSources(p,plugins) : undefined
  const headers = new Map(embedded?.documents.map(d=>[d.file,d.imports.join("\n")]))
  for (const file of [...kotlin,...headers.keys()]) {
    // The editor may request additional declarations before saving. Never
    // feed its working copy into KSP or the CLI's on-disk source graph.
    const source = headers.get(file) ?? p.virtualSources?.get(file)?.kotlin ?? readFileSync(file,"utf8")
    const sites = kotlinImports(source,file,globals)
    if (additions?.has(file)) sites.push(...kotlinImports(additions.get(file),file,globals))
    for (const site of sites) {
      const {parts,name} = site
      const pkg = parts.join(".")
      let entry
      try { entry = modules.get(pkg) ?? resolveImport(p,parts,site,declared,plugins) }
      catch (error) {
        if (idea && error.location) {
          const suggestion=dependencyAdvice(p.root,error,p.name)
          if (suggestion) advice.set(suggestion.name,suggestion)
          continue
        }
        throw error
      }
      if (name !== "*" && !identifier.test(name)) {
        if (idea) continue
        throw importError(site,"Expected a named JS export from "+pkg+", got "+name)
      }
      entry.sites.set(name,site)
      modules.set(pkg,entry)
    }
  }
  const entries = [...modules.keys()].sort().map(pkg => modules.get(pkg))
  const locals = {}
  const sidecars = p.sidecar ? {[p.sidecar]:p.api} : {}
  for (const entry of entries) {
    if (!entry.sites.has("*")) entry.exports = [...entry.sites.keys()].sort()
    if (entry.source) {
      if (!entry.loader && !scripts.includes(entry.source)) scripts.push(entry.source)
      if (entry.sidecar) sidecars[entry.sidecar] = entry.source
      else if (!entry.runtime && entry.module.startsWith("virtual:")) locals[entry.module] = entry.source
    }
  }
  const key = JSON.stringify([entries.map(e=>[e.pkg,e.source,e.module,e.exports]),[...globals].sort()])
  const resources = entries.filter(e=>e.loader).map(e=>e.source)
  return p.imports = { advice:[...advice.values()], entries, locals, sidecars, key, plugins, resources, kotlin, globals, embedded }
}

// Index paths, not every export in node_modules. Only an explicit request
// for a module not yet bound in Kotlin needs another TS lookup.
export function importCatalog(p, scripts, loaded) {
  const paths = new Map()
  const names = new Map()
  function register(parts, id) {
    let pkg = parts[0]
    for (const part of parts.slice(1)) {
      if (!segment.test(part)) return
      if (!names.has(pkg)) names.set(pkg,new Set())
      names.get(pkg).add(kotlinName(part))
      pkg += "."+part
    }
    paths.set(pkg,paths.has(pkg) && paths.get(pkg)!==id ? null : id)
  }
  for (const id of dependencies(p.manifestData)) if (!p.config.dependencies || p.config.dependencies.includes(id)) {
    const parts=["npm",...id.split("/")]
    register(parts,id)
    const dir=locate(p.root,id)
    if (!dir) continue
    const pkg=JSON.parse(readFileSync(join(dir,"package.json"),"utf8"))
    for (const [key,target] of Object.entries(pkg.exports ?? {})) {
      if (!key.startsWith("./") || !target) continue
      if (!key.includes("*")) {
        register([...parts,...key.slice(2).split("/")],id+key.slice(1))
        continue
      }
      const pattern=typeof target==="string" ? target : target.types ?? target.import ?? target.default
      if (typeof pattern!=="string" || !pattern.startsWith("./") || pattern.includes("..") || !pattern.includes("*")) continue
      const [before,after]=pattern.slice(2).split("*")
      for (const file of globSync(pattern.slice(2),{cwd:dir,followSymbolicLinks:false,ignore:["**/node_modules/**"]})) {
        const name=key.slice(2).replace("*",file.slice(before.length,file.length-after.length))
        if (pkg.exports["./"+name]!==null) register([...parts,...name.split("/")],id+"/"+name)
      }
    }
  }
  if (p.platform.types.includes("node")) for (const id of builtinModules) {
    if (!id.startsWith("_") && !id.includes(":")) register(["node",...id.split("/")],"node:"+id)
  }
  for (const file of scripts) {
    if (!/\.m?[jt]s$/.test(file) || /\.d\.m?ts$/.test(file)) continue
    for (const root of p.roots) if (file.startsWith(root+sep)) {
      const parts = relative(root,file).replace(/\.m?[jt]s$/,"").split(sep)
      register(["local",...parts],file)
      if (parts.length>1 && parts.at(-1)==="index") register(["local",...parts.slice(0,-1)],file)
    }
  }
  return { paths:Object.fromEntries(paths), names:Object.fromEntries([...names].map(([k,v])=>[k,[...v]])), loaded }
}

export function completeImport(context, pkg) {
  const catalog = context.catalog
  if (!catalog || (!/^(local|npm|node)(\.|$)/.test(pkg) && !Object.hasOwn(catalog.loaded ?? {},pkg))) return []
  const names = new Set(catalog.names[pkg] ?? [])
  const id = catalog.paths[pkg]
  let exports = catalog.loaded?.[pkg]
  if (id && !exports) {
    const path = join(context.root,"__kjs_completion.ts")
    const options = {maxNodeModuleJsDepth:1,...context.options,noEmit:true}
    const host = ts.createCompilerHost(options)
    const load = host.getSourceFile
    const index = ts.createSourceFile(path,"export * from "+JSON.stringify(id),ts.ScriptTarget.Latest,true)
    host.getSourceFile = (file,...args) => normalize(file)===path ? index : load(file,...args)
    const program = ts.createProgram([path,...context.roots],options,host)
    const checker = program.getTypeChecker()
    const mod = checker.getSymbolAtLocation(index.statements[0].moduleSpecifier)
    if (mod) {
      const members = checker.getExportsOfModule(mod).filter(s=>importable(checker,s))
      exports = members.map(s=>s.name)
      const labels = context.importLabels ??= Object.create(null)
      labels[pkg] = Object.fromEntries(members.map(s=>[s.name,symbolLabel(checker,s)]))
    }
  }
  for (const name of exports ?? []) names.add(kotlinName(name))
  return [...names].sort()
}

// Only the IDE requests an expression index. Resolve all public entry points
// together so re-exports share a TS program. Never load package JavaScript.
export function npmValues(context) {
  const items=Object.entries(context.catalog.paths).filter(([pkg,id])=>pkg.startsWith("npm.") && id)
  if (!items.length) return []
  const path=join(context.root,"__kjs_imports.ts")
  const options={maxNodeModuleJsDepth:1,...context.options,noEmit:true}
  const host=ts.createCompilerHost(options)
  const load=host.getSourceFile
  const code=items.map(([,id],i)=>"import * as m"+i+" from "+JSON.stringify(id)).join("\n")
  const index=ts.createSourceFile(path,code,ts.ScriptTarget.Latest,true)
  host.getSourceFile=(file,...args)=>normalize(file)===path?index:load(file,...args)
  const program=ts.createProgram([path,...context.roots],options,host)
  const checker=program.getTypeChecker()
  return items.flatMap(([pkg,id],i)=>{
    const mod=checker.getSymbolAtLocation(index.statements[i].moduleSpecifier)
    if (!mod) return []
    const names=checker.getExportsOfModule(mod).filter(s=>s.name!=="default" && importable(checker,s) &&
      symbolSpaces(checker,s).value).map(s=>kotlinName(s.name)).sort()
    return names.length ? [{path:pkg.split(".").map(kotlinName).join("."),id,names}] : []
  })
}
