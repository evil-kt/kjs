import ts from "typescript"
import {readFileSync} from "node:fs"
import {normalizePath} from "vite"

function directCall(n) {
  return ts.isCallExpression(n.parent) && n.parent.expression===n
}

// Only a module of ordinary functions is safe to instantiate twice. A
// top-level initializer or a runtime import may create state shared between
// the changed export and a caller that would otherwise keep the old module.
function parse(id,text) {
  if (typeof text!=="string") return
  const file=ts.createSourceFile(id,text,ts.ScriptTarget.Latest,true)
  if (!file.parseDiagnostics.length) return file
}
function erased(stmt) {
  return ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) ||
    ts.isImportDeclaration(stmt) && stmt.importClause?.isTypeOnly ||
    ts.isExportDeclaration(stmt) && stmt.isTypeOnly
}
function functions(file) {
  if (!file) return
  const items=new Map(),layout=[],escaped=new Set()
  let start=0
  for (const stmt of file.statements) {
    if (erased(stmt)) continue
    if (!ts.isFunctionDeclaration(stmt) || !stmt.body || !stmt.name || items.has(stmt.name.text) ||
        stmt.modifiers?.some(m=>m.kind!==ts.SyntaxKind.ExportKeyword)) return
    const reads=new Set()
    function walk(n) {
      if (ts.isIdentifier(n) && n!==stmt.name) {
        reads.add(n.text)
        if (!directCall(n)) escaped.add(n.text)
      }
      ts.forEachChild(n,walk)
    }
    // Include parameter defaults as well as the body. A local shadow can
    // overestimate the impact but must never hide an actual dependency.
    walk(stmt)
    if (reads.has("eval") || reads.has("arguments")) return
    layout.push(file.text.slice(start,stmt.body.getStart(file)))
    start=stmt.body.end
    items.set(stmt.name.text,{body:stmt.body.getText(file),reads,exported:!!stmt.modifiers?.length})
  }
  layout.push(file.text.slice(start))
  if ([...escaped].some(name=>items.has(name))) return
  return {items,layout}
}

export function changedFunctions(id,before,after) {
  const old=functions(parse(id,before)), next=functions(parse(id,after))
  if (!old || !next || JSON.stringify(next.layout)!==JSON.stringify(old.layout)) return
  const changed=new Set()
  for (const [name,fn] of next.items)
    if (fn.body!==old.items.get(name)?.body) changed.add(name)
  for (const name of changed) for (const [caller,fn] of next.items)
    if (fn.reads.has(name)) changed.add(caller)
  return new Set([...changed].filter(name=>next.items.get(name).exported))
}

// A barrel must forward from precisely one runtime module. Use the actual
// Vite edge so aliases need no second resolver. Multiple sources, cycles
// and namespace objects keep Vite's normal whole-module propagation.
function forwarded(file,names) {
  if (!file) return
  const result=new Set()
  for (const stmt of file.statements) {
    if (erased(stmt)) continue
    if (!ts.isExportDeclaration(stmt) || !stmt.moduleSpecifier) return
    if (!stmt.exportClause) for (const name of names) result.add(name)
    else if (ts.isNamedExports(stmt.exportClause)) {
      for (const item of stmt.exportClause.elements)
        if (!item.isTypeOnly && names.has((item.propertyName??item.name).text)) result.add(item.name.text)
    } else return
  }
  return result
}

function consumes(id,ids,names) {
  const file=parse(id,readFileSync(id,"utf8"))
  if (!file) return
  let affected=false,escaped=false
  const locals=new Set()
  for (const stmt of file.statements) {
    if (!ts.isImportDeclaration(stmt) || !ids.has(stmt.moduleSpecifier.text)) continue
    const clause=stmt.importClause
    if (!clause?.namedBindings || clause.name || !ts.isNamedImports(clause.namedBindings)) return
    for (const item of clause.namedBindings.elements) locals.add(item.name.text)
    if (clause.namedBindings.elements.some(item=>names.has((item.propertyName??item.name).text))) affected=true
  }
  // Passing a function as a value could expose two different identities
  // to old and new component instances. Only narrow direct invocations.
  function walk(n) {
    if (ts.isIdentifier(n) && locals.has(n.text) && !directCall(n)) escaped=true
    if (!escaped && !ts.isImportDeclaration(n)) ts.forEachChild(n,walk)
  }
  walk(file)
  return locals.size && !escaped ? affected : undefined
}

export function scriptRoots(graph,source,previous,project,locals,timestamp) {
  try {
    const changed=changedFunctions(source.id,previous.get(source.id),readFileSync(source.id,"utf8"))
    if (!changed?.size) return
    const bindings=Object.entries(locals??{})
    if (project.api) bindings.push(["virtual:kjs-api"+(project.multi?"/"+project.name:""),project.api])
    const output=normalizePath(project.output)+"/"
    const affected=new Set(),skipped=new Set(),visited=new Set()
    function visit(mod,names) {
      if (visited.has(mod) || !mod.id || mod.id!==mod.file || graph.getModulesByFile(mod.file)?.size!==1 ||
          mod.isSelfAccepting || mod.acceptedHmrExports || !mod.importers.size) return false
      visited.add(mod)
      const ids=new Set(bindings.filter(([,path])=>normalizePath(path)===normalizePath(mod.id)).map(([id])=>id))
      for (const parent of mod.importers) {
        if (!parent.id || parent.file!==parent.id || parent.acceptedHmrDeps.has(mod)) return false
        if (normalizePath(parent.id).startsWith(output) && parent.id.endsWith(".mjs")) {
          const used=consumes(parent.id,ids,names)
          if (used===undefined) return false
          if (used) affected.add(parent)
          else skipped.add(parent)
        } else {
          if (parent.importedModules.size!==1 || !parent.importedModules.has(mod)) return false
          const text=previous.get(parent.id)
          if (text!==readFileSync(parent.id,"utf8")) return false
          const via=forwarded(parse(parent.id,text),names)
          if (!via || !visit(parent,via)) return false
        }
      }
      return true
    }
    if (!visit(source,changed) || !affected.size || ![...skipped].some(mod=>!affected.has(mod))) return
    graph.invalidateModule(source,new Set(),timestamp,true)
    return [...affected]
  } catch {
    // A concurrent file move or a graph under reconstruction is not a
    // reason to lose the update.
    return
  }
}
