import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join, posix, relative, sep, normalize } from "node:path"
import ts from "typescript"
import { linkValues, applyValues } from "./export-values.mjs"
import { publicModule } from "./declarations.mjs"
import { exportedNames, splitStdlib } from "./stdlib.mjs"

const read = path => readFileSync(path,"utf8")
const stdlibDir = splitStdlib.slice(0,-4)+"/"
const specifier = (path, dest) => {
  const value = posix.relative(posix.dirname(path),dest)
  return value.startsWith(".") ? value : "./"+value
}

// Only publish imports for project sources with a real public exporter.
// Keep the index and TS rootDirs mirror private to the project cache.
export function indexSources(work,out,root,sources,privateFiles = new Set(), pending) {
  const index = join(work,"modules.tsv")
  const exists = path=>pending?.has(path) ? pending.get(path)!==null : existsSync(path)
  const put = (path,code)=>{
    if (pending) {
      if (!existsSync(path) || read(path)!==code) pending.set(path,code)
    } else {
      mkdirSync(dirname(path),{recursive:true})
      writeFileSync(path,code)
    }
  }
  const manifest = join(out,"kt-modules.json")
  const mirrorOf = file=>"kt/"+file.slice(0,-3)+".d.kt.ts"
  const inputs = new Set(sources.map(normalize))
  const modules = new Map(), entries = new Map()
  if (existsSync(index)) for (const row of read(index).split(/\r?\n/)) {
    if (!row) continue
    const [filename,path] = row.split("\t")
    const source = normalize(filename)
    if (!inputs.has(source) && !privateFiles.has(source)) continue
    if (!path?.endsWith(".mjs") || path.includes("\\") || path.startsWith("/") || path.split("/").includes(".."))
      throw Error("Invalid Kotlin module path for "+source)
    if (!exists(join(out,path))) continue
    modules.set(source,path)
    if (privateFiles.has(source)) continue
    const file = relative(root,source).split(sep).join("/")
    const adapter = path.slice(0,-4)+".export.mjs"
    if (file.startsWith("../") || !exists(join(out,adapter))) continue
    entries.set(file,adapter)
    if (exists(join(out,adapter.slice(0,-4)+".d.mts"))) {
      const mirror = mirrorOf(file)
      put(join(out,mirror),"export * from "+JSON.stringify(specifier(mirror,adapter))+";\n")
    }
  }
  if (pending) for (const file of Object.keys(JSON.parse(read(manifest)))) {
    if (file.split("/").includes("..") || file.includes("\\") || !file.endsWith(".kt")) throw Error("Invalid source index")
    if (!entries.has(file)) pending.set(join(out,mirrorOf(file)),null)
  }
  put(manifest,JSON.stringify(Object.fromEntries(entries))+"\n")
  return modules
}

export function entryDeclarations(out,entry,code,pending) {
  const paths = parse(entry,code).statements.filter(ts.isExportDeclaration)
    .map(s=>s.moduleSpecifier?.text).filter(Boolean).map(p=>posix.normalize(p))
  return (paths.filter(path=>{
    const file = join(out,path.slice(0,-4)+".d.mts")
    return pending.has(file) ? pending.get(file)!==null : existsSync(file)
  }).map(path=>"export * from "+JSON.stringify(specifier(entry,path))+";").join("\n") || "export {}")+"\n"
}
function parse(path, code) {
  const file = ts.createSourceFile(path,code,ts.ScriptTarget.Latest,true)
  if (file.parseDiagnostics.length) throw Error("Invalid Kotlin output "+path+": "+file.parseDiagnostics[0].messageText)
  return file
}
function apply(code, edits) {
  for (const [a,b,text] of edits.sort((a,b)=>b[0]-a[0])) code = code.slice(0,a)+text+code.slice(b)
  return code
}

// PER_FILE uses identical cross-module IDs but imports lazy class accessors.
// Preserve the compiler's edges between application and dependency files.
export function fileModule(path, code, {runtime, names, api, text, templates} = {}) {
  if (!runtime && !api && !text && !templates) return code
  const src = parse(path,code)
  const edits = []
  const lookups = new Set()
  for (const stmt of src.statements) {
    const node = stmt.moduleSpecifier
    if (!node?.text?.startsWith(".")) continue
    const resolved = posix.normalize(posix.join(posix.dirname(path),node.text))
    if ((text || templates) && resolved.endsWith("/dev/kjs/hmr/KjsText.mjs")) {
      for (const e of stmt.importClause?.namedBindings?.elements ?? [])
        if ((e.propertyName ?? e.name).text.startsWith("kjsText")) lookups.add(e.name.text)
    }
    if (runtime && (resolved === splitStdlib || resolved.startsWith(stdlibDir))) {
      const bindings = stmt.importClause?.namedBindings ?? stmt.exportClause
      for (const e of bindings?.elements ?? []) {
        const symbol = (e.propertyName ?? e.name).text
        if (!names.has(symbol)) throw Error("Missing Kotlin/JS runtime symbol "+symbol+" used by "+path)
      }
      edits.push([node.getStart(),node.end,JSON.stringify(resolved===splitStdlib?runtime.name:runtime.name+"/per-file")])
    } else if (node.text.startsWith("./") && api?.has(node.text.slice(2))) {
      edits.push([node.getStart(),node.end,JSON.stringify(specifier(path,node.text.slice(2)))])
    }
  }
  if (lookups.size) {
    // Only replace the fallback literal at a compiler-identified slot.
    // Rebuild from the unmodified JS so a text revert needs no JVM round.
    const slots = []
    const visit = n => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && lookups.has(n.expression.text) && n.arguments.length === 2) {
        const [id,value] = n.arguments
        if (ts.isStringLiteral(id) && ts.isStringLiteral(value))
          slots.push({start:value.getStart(), end:value.end, id:id.text})
      }
      ts.forEachChild(n,visit)
    }
    visit(src)
    // Keep only immutable spans and text, never the TS parser's syntax tree.
    const render = values => {
      const replacements = edits.slice()
      if (values) for (const {start,end,id} of slots) {
        if (Object.hasOwn(values,id)) replacements.push([start,end,JSON.stringify(values[id])])
      }
      return apply(code,replacements)
    }
    templates?.set(path,render)
    return render(text)
  }
  templates?.delete(path)
  return apply(code,edits)
}

// The per-file linker emits one declaration module per Kotlin file but uses
// unqualified type names across those files. Link types independently of
// the JS imports. In particular a Promise can refer to a class or a branded
// collection which has no JS import in this file at all.
export function declarationLinks(split,runtime,save,files) {
  const owners=new Map(), saved=new Set()
  const declarations=(files ?? moduleFiles(split)).filter(f=>f.endsWith(".export.d.mts"))
  for (const path of declarations) {
    if (path.startsWith("kotlin_stdlib_layout/")) continue
    for (const s of parse(path,read(join(split,path))).statements) {
      if (!s.name || !(ts.isInterfaceDeclaration(s) || ts.isClassDeclaration(s) || ts.isTypeAliasDeclaration(s)) ||
          !s.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)) continue
      const name=s.name.text
      owners.set(name,owners.has(name) ? null : path)
    }
  }
  return function link(path,body) {
    if (!body) return body
    const imports=new Map(), refs=new Set(), local=new Set()
    // The owner may be an .export.mjs path. Parse its declaration text
    // as TypeScript, including generic expressions in heritage clauses.
    const file=parse(path.replace(/\.mjs$/,".d.mts"),body)
    for (const s of file.statements) {
      if (s.name) local.add(s.name.text)
      if (ts.isImportDeclaration(s)) for (const e of s.importClause?.namedBindings?.elements ?? []) local.add(e.name.text)
    }
    function visit(t) {
      const id=ts.isTypeReferenceNode(t)?t.typeName:ts.isExpressionWithTypeArguments(t)?t.expression:null
      if (id && ts.isIdentifier(id) && !local.has(id.text) && owners.has(id.text)) {
        for (let parent=t;parent;parent=parent.parent)
          if (parent.typeParameters?.some(p=>p.name.text===id.text)) return ts.forEachChild(t,visit)
        refs.add(id.text)
      }
      ts.forEachChild(t,visit)
    }
    visit(file)
    for (const name of refs) {
      const source=owners.get(name)
      if (!source) throw Error("Ambiguous Kotlin type "+name+" in "+path+". Use @JsName to disambiguate it.")
      let target=source
      if (runtime && source.startsWith(stdlibDir)) {
        if (name==="Pair" || runtime.collectionViews && /^Kt(?:Mutable)?(?:Map|List|Set)$/.test(name)) target=null
        else {
          // A shared runtime can have a different set of collection types
          // than this link. Retain the compiler's exact brands and setters.
          target="kjs-types/"+source.slice(stdlibDir.length)
          if (!saved.has(target)) {
            saved.add(target)
            save(target,link(target,read(join(split,source))))
          }
        }
      }
      const from=target ? specifier(path,target.replace(/\.d\.mts$/,".mjs")) : runtime.name
      if (!imports.has(from)) imports.set(from,[])
      imports.get(from).push(name)
    }
    // In ambient declaration files, "export declare" alone leaves other
    // declarations implicitly exported too. Keep Nullable, KtSingleton and
    // generated row aliases local when the package re-exports many files.
    const boundary=file.statements.some(ts.isExportDeclaration) ? "" : "\nexport {}\n"
    return [...imports].map(([from,names])=>"import type { "+names.sort().join(", ")+" } from "+JSON.stringify(from)+"\n").join("")+body+boundary
  }
}

export function publicFile(path,js,body,index,libraries,runtime,link,values) {
  const keys = new Set()
  for (const s of parse(path,js).statements) if (ts.isExportDeclaration(s))
    for (const e of s.exportClause?.elements ?? []) keys.add(e.name.text)
  const selected = index && {...index,symbols:index.symbols.filter(s=>keys.has(s.jsExport?.owner?.split(".")[0] ?? s.jsExport?.name))}
  const result = publicModule(js,body,selected,libraries,runtime?.name ?? specifier(path,splitStdlib))
  applyValues(result,values?.get(path))
  if (result.types && link) result.types=link(path,result.types)
  return {...result,privateBridge:keys.has("__kjsComponents")}
}

export function valueLinks(split,name,values) {
  if (!values?.length) return
  const entry=name+".mjs"
  const files=parse(entry,read(join(split,entry))).statements.filter(ts.isExportDeclaration)
    .map(s=>s.moduleSpecifier?.text).filter(Boolean).map(p=>posix.normalize(p))
  return linkValues(values,new Map(files.map(p=>[p,read(join(split,p))])))
}

// ESM 模块名与导入路径始终使用正斜杠。
const moduleFiles = dir => readdirSync(dir,{recursive:true}).map(file=>file.split(sep).join("/"))

export function emitFiles({split,out,name,runtime,index,libraries=[],types=true,api,dev=false,text,templates,
                           values,additions=valueLinks(split,name,values)}) {
  const names = runtime && exportedNames(runtime)
  const files = moduleFiles(split)
  const save = (relative,content) => {
    const path=join(out,relative)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,content)
  }
  const entry = name+".mjs"
  const link = types && declarationLinks(split,runtime,save,files)
  const root = parse(entry,read(join(split,entry)))
  const exported = new Set(root.statements.filter(ts.isExportDeclaration)
    .map(s=>s.moduleSpecifier?.text).filter(Boolean).map(p=>posix.normalize(p)))
  const declarations = []
  for (const path of files) {
    if (runtime && (path.startsWith(stdlibDir) || path.startsWith(splitStdlib) ||
        path.startsWith("kotlin_stdlib_layout/") || path.startsWith("kotlin_stdlib_layout.mjs"))) continue
    if (path.endsWith(".mjs.map")) { save(path,read(join(split,path))); continue }
    if (!path.endsWith(".mjs")) continue
    let js = fileModule(path,read(join(split,path)),{runtime,names,api,text,templates})
    if (exported.has(path)) {
      const dts = path.slice(0,-4)+".d.mts"
      const body = types && existsSync(join(split,dts)) ? read(join(split,dts)) : undefined
      const result = publicFile(path,js,body,index,libraries,runtime,link,additions)
      js = result.js
      if (body !== undefined && !(dev && result.privateBridge)) {
        save(dts,result.types)
        declarations.push("export * from "+JSON.stringify(specifier(entry,path))+";")
      }
    } else if (types && path.endsWith(".export.mjs")) {
      const dts = path.slice(0,-4)+".d.mts"
      if (existsSync(join(split,dts))) save(dts,link(path,read(join(split,dts))))
    }
    save(path,js)
  }
  if (types) save(name+".d.mts",(declarations.join("\n") || "export {}")+"\n")
  if (!dev) copyFileSync(join(split,name+".klib"),join(out,name+".klib"))
  return names
}

// K2 per-file emits one lazy class accessor for each component. KSP imports
// it under a compiler-generated alias. Forward only those exports through
// Vite's persistent hot.data. The factory owns the accept callback.
export function componentModule(code,path,{scope,names,update}) {
  const file = parse(path,code)
  const exports = new Map(), functions = new Set()
  for (const stmt of file.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && !stmt.parameters.length) functions.add(stmt.name.text)
    if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier)
      for (const e of stmt.exportClause?.elements ?? []) exports.set((e.propertyName ?? e.name).text,e)
  }
  const getters = names.map(n=>n.split(".").at(-1))
  if (getters.some(n=>!exports.has(n) || !functions.has(n)) || code.includes("__kjsFile")) return
  const edits = getters.map((name,i)=>{
    const e = exports.get(name)
    return [e.getStart(),e.end,"__kjsFileClass"+i+" as "+e.name.getText()]
  })
  const meta = JSON.stringify({scope,names,changed:update?.changed ?? [],timestamp:update?.timestamp,mode:update?.mode})
  return apply(code,edits) + `
export const __kjsFile = { ...${meta}, getters: [${getters.join(", ")}] }
// A dependency update may reuse the cached transform of this importer.
// Vite tags the accepted module URL with the current update timestamp.
const __kjsTime = Number(new URL(import.meta.url).searchParams.get("t"))
if (__kjsTime && __kjsTime !== __kjsFile.timestamp) {
  Object.assign(__kjsFile, { changed: __kjsFile.names, timestamp: __kjsTime, mode: "incremental" })
}
export const __kjsFileCell = import.meta.hot ? (import.meta.hot.data.kotlin ??= { ...__kjsFile }) : __kjsFile
${getters.map((_,i)=>"function __kjsFileClass"+i+"() { return __kjsFileCell.getters["+i+"]() }").join("\n")}
`
}

// Accept the implementation at the KSP factory. This keeps the Vue
// definition stable even if a parent and a child share the changed helper.
export function factoryModule(code, path, {implementation,name}) {
  const source = specifier(path,implementation)
  return code + `
import { replace as __kjsFileReplace } from "virtual:kjs-file-hmr"
import { nextTick as __kjsFileTick } from "vue"
if (import.meta.hot) {
  import.meta.hot.accept(${JSON.stringify(source)}, next => {
    if (!next?.__kjsFileCell) return import.meta.hot.invalidate("Missing Kotlin component boundary")
    __kjsFileReplace(import.meta.hot,next.__kjsFileCell,next.__kjsFile,__kjsFileTick,${JSON.stringify(name)})
  })
}
`
}

// A public component also reaches virtual:kotlin through its .export.mjs
// adapter. Keep that ESM binding live without reloading the whole barrel.
// Only accept the compiler's class-only adapter shape. Mixed public APIs
// must propagate to their ordinary Vite importers.
export function componentExports(code,path,implementation,names) {
  const source=specifier(path,implementation)
  const imported=new Set(), locals=new Set(), exports=[]
  for (const s of parse(path,code).statements) {
    if (ts.isImportDeclaration(s) && s.moduleSpecifier.text===source) {
      const bindings=s.importClause?.namedBindings
      if (!bindings || !ts.isNamedImports(bindings)) return code
      for (const b of bindings.elements) imported.add(b.name.text)
    } else if (ts.isVariableStatement(s) && !s.modifiers?.length &&
               !(s.declarationList.flags & ts.NodeFlags.Const)) {
      for (const d of s.declarationList.declarations) {
        const init=d.initializer
        if (!ts.isIdentifier(d.name) || !init || !ts.isCallExpression(init) || init.arguments.length ||
            !ts.isIdentifier(init.expression) || !imported.has(init.expression.text)) return code
        locals.add(d.name.text)
      }
    } else if (ts.isExportDeclaration(s) && !s.moduleSpecifier && s.exportClause && ts.isNamedExports(s.exportClause)) {
      exports.push(...s.exportClause.elements)
    } else return code
  }
  const classes=names.map(name=>name.split(".").at(-1))
  const assignments=[]
  for (const e of exports) {
    const local=(e.propertyName ?? e.name).text
    const index=classes.indexOf(e.name.text)
    if (index<0 || !locals.has(local)) return code
    assignments.push(local+" = update.getters["+index+"]()")
  }
  if (!assignments.length || assignments.length!==classes.length) return code
  return code + `
if (import.meta.hot) {
  import.meta.hot.accept(${JSON.stringify(source)}, next => {
    const update = next?.__kjsFile
    if (!update || JSON.stringify(update.names) !== ${JSON.stringify(JSON.stringify(names))})
      return import.meta.hot.invalidate("Kotlin component exports changed")
    ${assignments.join("\n    ")}
  })
}
`
}
