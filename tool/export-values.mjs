import {readFileSync} from "node:fs"
import {posix} from "node:path"
import ts from "typescript"

// A hook is owned by the selected local plugin. Only the resolved contract
// participates in output. Never import or execute application JS at build time.
export function publicValues(api,sources) {
  const records=[]
  if (!api.exportPlugins?.length) return records
  const files=sources.map(file=>({file,read:()=>readFileSync(file,"utf8")}))
  for (const plugin of api.exportPlugins) {
    const values=plugin.projectExports({files,root:api.context.root})
    if (values==null) continue
    if (!Array.isArray(values)) throw Error("Expected public exports from "+plugin.name)
    for(const {name,origin,factory,type} of values) {
      if (!identifier(factory)) throw Error("Invalid public factory from "+plugin.name)
      const declaration=publicSignature(plugin.name,name,origin,type)
      records.push({name,origin,factory,declaration})
    }
  }
  return records
}

const identifier=key=>typeof key==="string" && /^[A-Za-z_$][\w$]*$/.test(key)
export function publicSignature(plugin,name,origin,type) {
  if (![name,origin].every(identifier) || typeof type!=="string" || !type.trim())
    throw Error("Invalid public export from "+plugin)
  const declaration="export declare const "+name+": "+type+";"
  const src=ts.createSourceFile("export.d.mts",declaration,ts.ScriptTarget.Latest,true)
  const stmt=src.statements[0]
  const item=stmt && ts.isVariableStatement(stmt) && stmt.declarationList.declarations[0]
  if (src.parseDiagnostics.length || src.statements.length!==1 || !item || stmt.declarationList.declarations.length!==1 ||
      item.name.text!==name || item.initializer || !item.type || item.type.getText(src)!==type.trim())
    throw Error("Expected one TypeScript type for "+name)
  return "/** @kjsView "+plugin+" @kjsOrigin "+origin+" @see {@link "+origin+"} */\n"+declaration
}

function definitions(modules) {
  const names=new Map()
  for (const [path,text] of modules) {
    const src=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS)
    const add=(key,local)=>{
      if(names.has(key)) throw Error("Ambiguous public export "+key)
      names.set(key,{path,local})
    }
    for(const stmt of src.statements) {
      if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const e of stmt.exportClause.elements) add(e.name.text,(e.propertyName??e.name).text)
      } else if(stmt.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)) {
        if(stmt.name) add(stmt.name.text,stmt.name.text)
        if(ts.isVariableStatement(stmt)) for(const d of stmt.declarationList.declarations)
          if(ts.isIdentifier(d.name)) add(d.name.text,d.name.text)
      }
    }
  }
  return names
}

// Place a value beside its Kotlin origin so .kt imports and the package
// barrel share the same ESM binding. A KSP factory can live in another file.
export function linkValues(records,modules) {
  if (!records?.length) return
  const names=definitions(modules), additions=new Map(), used=new Set(names.keys())
  for(const {name,origin,factory,declaration} of records) {
    if(used.has(name)) throw Error("Conflicting public JS export '"+name+"'")
    used.add(name)
    const owner=names.get(origin), target=names.get(factory)
    if(!owner || !target) throw Error("Missing public Kotlin export '"+(!owner?origin:factory)+"' for "+name)
    const {path}=owner
    let code="", local=target.local
    const id="__kjs_view_"+name
    if(target.path!==path) {
      const spec=posix.relative(posix.dirname(path),target.path)
      local=id+"_factory"
      code="import { "+factory+" as "+local+" } from "+JSON.stringify(spec.startsWith(".")?spec:"./"+spec)+";\n"
    }
    if(modules.get(path).includes(id)) throw Error("Conflicting local JS name "+id)
    const extra=additions.get(path)??{js:"",types:""}
    extra.js+="\n"+code+"const "+id+" = "+local+"();\nexport { "+id+" as "+name+" };\n"
    extra.types+="\n"+declaration+"\n"
    additions.set(path,extra)
  }
  return additions
}

export function applyValues(result,extra) {
  if(extra) {
    result.js+=extra.js
    if(result.types!==undefined) result.types+=extra.types
  }
  return result
}
