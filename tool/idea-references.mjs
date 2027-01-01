import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, extname, join, sep, normalize } from "node:path"
import ts from "typescript"
import { vueDocuments } from "./idea-vue.mjs"
import { propertyKeys } from "./idea-keys.mjs"
import { typeContext } from "./typescript.mjs"
import { ScriptSnapshots } from "./snapshots.mjs"

const read = file => readFileSync(file,"utf8").replace(/\r\n?/g,"\n")
const digest = text => createHash("sha256").update(text).digest("hex")

// Generic shape alone is insufficient: a function can return a different
// object of T. Require the exact parameter symbol and a body that only returns it.
function forwardsArgument(checker, signature) {
  const fn = signature.getDeclaration()
  if (!fn || !(ts.isFunctionDeclaration(fn)||ts.isArrowFunction(fn)||ts.isFunctionExpression(fn)) ||
      !fn.body || fn.asteriskToken || fn.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword) ||
      fn.parameters.length!==1 || fn.typeParameters?.length!==1) return false
  const parameter=fn.parameters[0]
  if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.initializer ||
      parameter.questionToken || !parameter.type) return false
  const type=checker.getTypeAtLocation(parameter.type)
  if (!(type.flags & ts.TypeFlags.TypeParameter) || type!==signature.getReturnType()) return false
  let result=fn.body
  if (ts.isBlock(result)) {
    if (result.statements.length!==1 || !ts.isReturnStatement(result.statements[0])) return false
    result=result.statements[0].expression
  }
  while (result && ts.isParenthesizedExpression(result)) result=result.expression
  const parameterSymbol=checker.getSymbolAtLocation(parameter.name)
  return result && ts.isIdentifier(result) && parameterSymbol && checker.getSymbolAtLocation(result)===parameterSymbol
}

// Only replace declarations with an identifiable owner. Keep Kotlin's own
// preamble, imports, private helpers and other exports verbatim. The offsets
// are UTF-16, relative to the immutable, LF-normalized compiler output.
function exportRanges(src) {
  const ranges = []
  for (const decl of src.statements) {
    if (!decl.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)) continue
    const kind = ts.isClassDeclaration(decl) ? "class" :
      ts.isFunctionDeclaration(decl) ? "function" :
      ts.isModuleDeclaration(decl) ? "namespace" :
      ts.isVariableStatement(decl) && decl.declarationList.declarations.length===1 ? "property" : null
    if (!kind) continue
    const name = kind==="property" ? decl.declarationList.declarations[0].name : decl.name
    if (!name || !ts.isIdentifier(name)) continue
    const tag=ts.getJSDocTags(decl).find(t=>t.tagName.text==="kjsView")
    const plugin=typeof tag?.comment==="string" ? tag.comment.trim() : undefined
    ranges.push({kind,name:name.text,start:plugin?tag.parent.getStart(src):decl.getStart(src),end:decl.end,
      ...plugin?{plugin}:{}})
  }
  return ranges
}

// Lazy, per-environment factories. An adapter translates a physical document
// into a service script, with a range() mapping back to the editable source.
export const documentAdapters = {".vue":vueDocuments}

// A session owns the compiler objects. Only real file ranges, digests and
// exported declaration keys cross into IntelliJ. Do not use TsView IDs as
// symbol IDs: two independent classes can have identical structural types.
export function sourceProvider(p, scripts, types, entries, {adapters = documentAdapters,missing = false,origins=[]} = {}) {
  const {options:settings,roots} = typeContext(p)
  const fir = new Map()
  for (const [file,owner,kind,name,firKey,declared] of origins) {
    const route = JSON.stringify([p.perFile ? file : null,owner,kind,name])
    fir.set(route,fir.has(route) ? null : {firKey,declared})
  }
  const localApis = new Set([p.api,...(p.imports?.entries ?? []).map(entry=>entry.source)].filter(Boolean))
  const base = types ? dirname(types) : p.cache
  const rootDirs = [p.root,join(base,"kt"),...(settings.rootDirs ?? []).filter(dir =>
    dir!==p.root && !dir.startsWith(join(p.root,".kjs")+sep) && !dir.startsWith(join(p.root,".kjs-idea")+sep))]
  const options = {...settings,allowJs:true,allowArbitraryExtensions:true,noEmit:true,
    rootDirs,paths:{...settings.paths,
      ...(types ? {"virtual:kotlin":[types],["virtual:kotlin/"+p.name]:[types]} : {})}}
  const output = new Map(Object.entries(entries).map(([file,entry])=>
    [join(base,entry.replace(/\.mjs$/,".d.mts")),join(p.root,file)]))
  if (types && !p.perFile) output.set(types,null)
  let revision = 0, nextProjection = 0
  // Ephemeral keys for checker-created members. Cached results and newly
  // scanned documents can coexist; never recycle a key inside this provider.
  const projections = new WeakMap()
  function projectionOf(symbol) {
    if (!projections.has(symbol)) projections.set(symbol,String(++nextProjection))
    return projections.get(symbol)
  }
  const mappers = new Map(), files = new Map(), current = new Map(), declarations = new Map()
  const layout = []
  // A property can be renamed and undone before Kotlin is saved. Keep the
  // emitted ABI as an immutable baseline. Only edit accessor names in an
  // in-memory TS snapshot, never a .d.mts on disk.
  for (const [file,kotlin] of output) {
    const text = read(file)
    const src = ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true)
    layout.push({file,kotlin,digest:digest(text),ranges:exportRanges(src)})
    const members = []
    for (const stmt of src.statements) if (ts.isClassDeclaration(stmt) && stmt.name) {
      for (const member of stmt.members) if (propertyDeclaration(member) && ts.isIdentifier(member.name)) {
        members.push({owner:stmt.name.text,name:member.name.text,start:member.name.getStart(),end:member.name.end})
      }
    }
    declarations.set(file,{text,kotlin,members:members.reverse(),version:0,snapshot:ts.ScriptSnapshot.fromString(text)})
  }
  function propertyDeclaration(n) {
    return ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) || ts.isPropertyDeclaration(n) ||
      ts.isPropertySignature(n)
  }
  const get = file=>files.get(normalize(file)) ?? declarations.get(normalize(file))
  const disk = new ScriptSnapshots().open()
  const host = {
    ...ts.sys,
    // System exposes a boolean, LanguageServiceHost expects a callback.
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCompilationSettings:()=>options,
    getCurrentDirectory:()=>p.root,
    getDefaultLibFileName:ts.getDefaultLibFilePath,
    getScriptFileNames:()=>[...new Set([...roots,...files.keys(),...output.keys(),...(types?[types]:[])])],
    getScriptVersion:file=>String(get(file)?.version ?? disk.getScriptVersion(file)),
    getScriptSnapshot(file) {
      const data = get(file)
      if (data) return data.snapshot
      return disk.getScriptSnapshot(file)
    },
    fileExists:file=>!!get(file) || disk.fileExists(file),
    readFile(file) {
      const data=get(file)?.snapshot
      return data ? data.getText(0,data.getLength()) : disk.readFile(file)
    }
  }
  const service = ts.createLanguageService(host)
  // Cache source locations, never checker symbols. Track the whole import
  // closure, including barrels and modules searched for a missing export.
  // Unknown edges, ambient/global scripts and virtual adapters are conservative.
  let previous = new Map(), lastScanned = [], lastRenames
  const isolatedModule=file=>file && ts.isExternalModule(file) && Array.isArray(file.imports) &&
    !file.moduleAugmentations?.length && !file.referencedFiles?.length && !file.typeReferenceDirectives?.length
  function dependencies(source,checker) {
    const visited = new Set(), versions = new Map()
    const queue = [source]
    while (queue.length) {
      const file = queue.pop()
      if (visited.has(file.fileName)) continue
      visited.add(file.fileName)
      if (!isolatedModule(file)) return null
      const data = get(file.fileName)
      if (data) versions.set(normalize(file.fileName),data.version)
      for (const ref of file.imports) {
        const symbol = checker.getSymbolAtLocation(ref)
        const target = symbol?.declarations?.length===1 && symbol.declarations[0]
        if (!target || !ts.isSourceFile(target)) return null
        const path = normalize(target.fileName)
        if (!files.has(path) && !declarations.has(path) && !path.startsWith(base+sep)) return null
        queue.push(target)
      }
    }
    return versions
  }
  function index(overlays = new Map(), renames = [], signal, drafts = new Map()) {
    const problems = missing ? ["Kotlin declarations unavailable in "+p.name+". Check the compilation errors."] : []
    const properties = renames.filter(r=>r.module===p.name && /^[\p{L}_][\p{L}\p{N}_]*$/u.test(r.to))
    const renameKey = JSON.stringify(properties)
    const reusable = previous
    previous = new Map()
    lastScanned = []
    let invalidated = renameKey!==lastRenames
    const edits=[]
    for (const [path,data] of declarations) {
      // Only the output paths selected by this environment are addressable.
      // A full FIR snapshot already contains the current property names.
      const draft = drafts.get(path)
      let text = draft ?? data.text
      if (draft===undefined) for (const m of data.members) {
        const member = properties.find(r=>r.kotlin===data.kotlin && r.owner===m.owner && r.from===m.name)
        if (member) text=text.slice(0,m.start)+member.to+text.slice(m.end)
      }
      if (text!==(data.overlay ?? data.text)) {
        data.snapshot=ts.ScriptSnapshot.fromString(text)
        data.version=++revision
        data.overlay=text
      }
    }
    for (const file of scripts) {
      const text = overlays.get(file) ?? read(file)
      const old = current.get(file)
      if (old?.text === text) continue
      if (!old || old.id!==file || !reusable.has(old.id)) invalidated=true
      else edits.push(file)
      let projection
      const extension = extname(file)
      if (Object.hasOwn(adapters,extension)) {
        if (old) { files.delete(old.id); current.delete(file) }
        try {
          if (!mappers.has(extension)) mappers.set(extension,adapters[extension](ts,options))
          projection = mappers.get(extension).project(file,text)
          if (!projection) throw Error("Missing document projection")
        } catch (e) { problems.push(file+": "+e.message); continue }
      }
      const doc = {file,text,digest:digest(text),version:++revision,...(projection ?? {
        id:file,snapshot:ts.ScriptSnapshot.fromString(text),
        range:(start,end)=>({start,end,editable:true})
      })}
      if (files.has(doc.id) && files.get(doc.id)!==old) throw Error("Ambiguous service file "+doc.id)
      current.set(file,doc)
      files.set(doc.id,doc)
    }
    const program = service.getProgram()
    // A newly introduced global declaration may affect files which never
    // imported the edited module. Do not reuse the previous import closure.
    if (edits.some(file=>!isolatedModule(program.getSourceFile(file)))) invalidated=true
    const checker = program.getTypeChecker()
    const targets = new Map(), names = new Set()
    const allLinks = [], allNavigation = [], parts = [], returns = [], forwarders = [], next = new Map()
    for (const [path,kotlin] of output) {
      const file = program.getSourceFile(path)
      if (!file) { problems.push("Missing Kotlin export declarations: "+path); continue }
      function register(n, owner, kind) {
        if (!n.name || !ts.isIdentifier(n.name)) return
        const name = n.name.text
        const symbol = checker.getSymbolAtLocation(n.name)
        if (symbol) {
          const original = properties.find(r=>r.kotlin===kotlin && r.owner===owner && r.to===name)?.from ?? name
          const origin = fir.get(JSON.stringify([kotlin,owner,kind,original]))
          const target = {kotlin,owner,name,kind,original,...origin}
          targets.set(symbol,target)
          // Multiple accessors, overloads and merged declarations contribute
          // distinct source tokens to the same logical export.
          parts.push({...target,file:path,start:n.name.getStart(file),end:n.name.end,
            role:ts.isGetAccessorDeclaration(n)?"READ":ts.isSetAccessorDeclaration(n)?"WRITE":
              ts.isFunctionDeclaration(n)?"CALL":"CONTRIBUTION"})
          names.add(name)
        }
      }
      for (const declaration of file.statements) {
        if ((ts.isClassDeclaration(declaration)||ts.isInterfaceDeclaration(declaration)) && declaration.name) {
          register(declaration,"","class")
          for (const prop of declaration.members) {
            if (propertyDeclaration(prop)) register(prop,declaration.name.text,"property")
          }
        } else if (ts.isFunctionDeclaration(declaration)) register(declaration,"","function")
      }
      // Public view identifiers navigate to a local declaration. Renaming
      // the Kotlin class must not silently rename the plugin's JS API.
      for (const declaration of file.statements) if (ts.isVariableStatement(declaration)) {
        const origin=ts.getJSDocTags(declaration).find(t=>t.tagName.text==="kjsOrigin")?.comment
        if (typeof origin!=="string") continue
        const owner=file.statements.find(s=>(ts.isClassDeclaration(s)||ts.isFunctionDeclaration(s)) && s.name?.text===origin.trim())
        const target=owner && targets.get(checker.getSymbolAtLocation(owner.name))
        const name=declaration.declarationList.declarations[0]?.name
        const key=name && checker.getSymbolAtLocation(name)
        if (!target || !key) continue
        names.add(name.text)
        targets.set(key,target)
      }
    }

    function rootsOf(symbol) {
      if (!symbol) return []
      if (symbol.flags & ts.SymbolFlags.Alias) symbol=checker.getAliasedSymbol(symbol)
      return [...new Set(checker.getRootSymbols(symbol))]
    }
    // Relate an imported function's projected result to a Kotlin declaration.
    // K2 will verify the *actual callee* in the host. An equal structural row
    // or an unrelated function with the same name is never a witness.
    function returnMembers(source) {
      if (!source.symbol) return
      for (const entry of checker.getExportsOfModule(source.symbol)) {
        const fn=entry.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(entry) : entry
        if (!fn.valueDeclaration) continue
        const signatures=checker.getTypeOfSymbolAtLocation(fn,fn.valueDeclaration).getCallSignatures()
        if (!signatures.length) continue
        if (signatures.length===1 && forwardsArgument(checker,signatures[0])) {
          forwarders.push({source:normalize(source.fileName),export:entry.name})
          continue
        }
        const found=new Map()
        for (const sig of signatures) {
          const result=checker.getNonNullableType(sig.getReturnType())
          for (const member of result.getProperties()) {
            const roots=rootsOf(member)
            for (const root of roots) {
              const target=targets.get(root)
              if (!target && root.name===member.name) {
                // Keep foreign source coordinates separate from the Kotlin
                // edit graph. Use the current TS document, including drafts.
                for (const decl of root.declarations ?? []) {
                  if (!decl.name || !ts.isIdentifier(decl.name) || decl.name.text!==member.name) continue
                  const dest=files.get(normalize(decl.getSourceFile().fileName))
                  if (!dest) continue
                  const span=dest.range(decl.name.getStart(),decl.name.end)
                  if (span && dest.text.slice(span.start,span.end)===member.name)
                    allNavigation.push({module:normalize(source.fileName),export:entry.name,member:member.name,
                      file:dest.file,offset:span.start})
                }
              }
              if (member===root || target?.kind!=="property" || member.name!==target.name) continue
              found.set(root,{...target,source:normalize(source.fileName),export:entry.name,projection:projectionOf(member),
                edit:signatures.length===1 && roots.length===1?"direct":"uncertain"})
            }
          }
        }
        returns.push(...found.values())
      }
    }
    for (const [path,doc] of files) {
      const source = program.getSourceFile(path)
      if (!source) { problems.push("Cannot analyze "+doc.file); continue }
      if (localApis.has(doc.file) && doc.id===doc.file) returnMembers(source)
      const cached = !invalidated && reusable.get(path)
      if (cached && [...cached.versions].every(([key,value])=>get(key)?.version===value)) {
        allLinks.push(...cached.links)
        allNavigation.push(...cached.navigation)
        next.set(path,cached)
        continue
      }
      lastScanned.push(doc.file)
      const links = new Map(), navigation = []
      // Follow linked local imports back into the physical declaration. A
      // re-export or a renamed import need not have the same label there.
      if (source.symbol) for (const entry of checker.getExportsOfModule(source.symbol)) {
        const original=rootsOf(entry)
        const decl = original.length===1 && original[0].declarations?.[0]
        const dest = decl && files.get(normalize(decl.getSourceFile().fileName))
        if (!dest || !decl.name || !ts.isIdentifier(decl.name)) continue
        const range=dest.range(decl.name.getStart(),decl.name.end)
        if (range) navigation.push({module:doc.file,export:entry.name,file:dest.file,offset:range.start})
      }
      // Include local import names for navigation. Still require a match
      // against the original symbol, even when a local shadows this name.
      const aliases = new Set()
      for (const stmt of source.statements) if (ts.isImportDeclaration(stmt)) {
        const bindings = stmt.importClause?.namedBindings
        if (bindings && ts.isNamedImports(bindings))
          for (const element of bindings.elements) aliases.add(element.name.text)
      }
      function link(n,symbol,form="direct") {
        const origins = rootsOf(symbol)
        const known = origins.filter(s=>targets.has(s))
        if (!known.length) return
        const string = ts.isStringLiteralLike(n)
        const start = n.getStart(source)+(string?1:0), end = n.end-(string?1:0)
        const range = doc.range(start,end)
        if (!range || doc.text.slice(range.start,range.end)!==n.text) return
        for (const s of known) {
          const target = targets.get(s)
          const ambiguous = origins.length!==1
          const edit = ambiguous || !range.editable ? "uncertain" :
            (target.kind==="property" && target.name===n.text ? form : "navigate")
          const key = JSON.stringify([doc.file,range.start,range.end,target])
          const derived = origins.length>1 || !(symbol.flags & ts.SymbolFlags.Alias) && symbol!==s
          links.set(key,{...target,file:doc.file,start:range.start,end:range.end,edit,
            ...(derived ? {projection:projectionOf(symbol)} : {}),
            ...(string && ts.isLiteralTypeNode(n.parent) ? {role:"TYPE"} : {})})
        }
      }
      function property(type,n,form) {
        if (type) link(n,checker.getPropertyOfType(checker.getNonNullableType(type),n.text),form)
      }
      const visitKey=propertyKeys(program,checker,names,property)
      function visit(n) {
        visitKey(n)
        if (ts.isPropertyAccessExpression(n)) link(n.name,checker.getSymbolAtLocation(n.name))
        else if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression))
          property(checker.getTypeAtLocation(n.expression),n.argumentExpression)
        else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent) && !n.dotDotDotToken) {
          const key = n.propertyName ?? n.name
          if (ts.isIdentifier(key)||ts.isStringLiteralLike(key))
            property(checker.getTypeAtLocation(n.parent),key,n.propertyName?"direct":"destructure")
        } else if (ts.isIdentifier(n) && (names.has(n.text)||aliases.has(n.text)||ts.isImportSpecifier(n.parent))) {
          const symbol = checker.getSymbolAtLocation(n)
          if (rootsOf(symbol).some(s=>targets.get(s)?.kind==="class"||targets.get(s)?.kind==="function")) link(n,symbol)
        }
        ts.forEachChild(n,visit)
      }
      if (targets.size) visit(source)
      const found = [...links.values()]
      allLinks.push(...found)
      allNavigation.push(...navigation)
      const versions = doc.id===doc.file && dependencies(source,checker)
      if (versions) next.set(path,{links:found,navigation,versions})
    }
    if (!problems.length && !signal?.aborted) {
      previous = next
      lastRenames = renameKey
    }
    return {module:p.name,problems,links:allLinks,navigation:allNavigation,parts,returns,forwarders,
      documents:[...current.values()].map(({file,digest})=>({file,digest}))}
  }
  return {module:p.name,layout,index,get scanned(){return lastScanned},dispose(){
    service.dispose()
    disk.dispose()
    previous.clear()
    for (const mapper of mappers.values()) mapper.dispose()
    mappers.clear()
  }}
}
