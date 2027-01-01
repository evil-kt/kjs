import {existsSync,readFileSync,realpathSync,statSync} from "node:fs"
import {SourceMap} from "node:module"
import {dirname,isAbsolute,join,relative,resolve,sep,normalize as normalizePath} from "node:path"
import ts from "typescript"

// Keep offsets in the same LF-normalized UTF-16 coordinates as IDEA documents.
// Source maps are package input. Do not follow URLs or paths outside the owner.
function ownerOf(path) {
  for (let dir=dirname(path);dirname(dir)!==dir;dir=dirname(dir)) {
    if (existsSync(join(dir,"package.json"))) return dir
    if (dir.endsWith(sep+"node_modules")) break
  }
}
function local(root,base,ref,inputs) {
  if (typeof ref!=="string" || !ref || /[\\?#:\0]/.test(ref) || isAbsolute(ref)) return
  const file=resolve(base,decodeURIComponent(ref))
  const inside=path=>{
    const rel=relative(root,path)
    return !isAbsolute(rel) && rel.split(sep)[0]!==".."
  }
  if (!inside(file)) return
  const path=realpathSync(file)
  if (!inside(path)) return
  const stat=statSync(path)
  if (!stat.isFile() || stat.size>8*1024*1024) return
  inputs.add(path)
  return path
}
const normalize=text=>text.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n")
const read=file=>normalize(readFileSync(file,"utf8"))
const lineStarts=text=>[0,...Array.from(text.matchAll(/[\n\u2028\u2029]/g),m=>m.index+1)]
function declarationMap(file,inputs) {
  const path=realpathSync(file.fileName)
  const root=ownerOf(path)
  if (!root) return
  const ref=/\/\/[#@]\s*sourceMappingURL=([^\r\n]+)\s*$/.exec(file.text)?.[1]?.trim()
  if (!ref) return
  let payload,base=dirname(path)
  if (/^data:application\/json(?:;charset=[\w-]+)?;base64,/i.test(ref)) {
    if (ref.length>8*1024*1024) return
    payload=JSON.parse(Buffer.from(ref.slice(ref.indexOf(",")+1),"base64").toString())
  } else {
    if (!ref.endsWith(".map")) return
    const map=local(root,base,ref,inputs)
    if (!map) return
    base=dirname(map)
    payload=JSON.parse(read(map))
  }
  if (payload.version!==3 || !Array.isArray(payload.sources) || typeof payload.mappings!=="string") return
  const sourceRoot=payload.sourceRoot || ""
  const map=new SourceMap({...payload,sourceRoot:""})
  const documents=new Map()
  return (line,column,name)=>{
    const entry=map.findEntry(line,column)
    if (entry.generatedLine!==line || entry.generatedColumn!==column || !entry.originalSource) return
    const ref=(sourceRoot ? sourceRoot.replace(/\/$/,"")+"/" : "")+entry.originalSource
    if (!/\.[cm]?[jt]sx?$/.test(ref)) return
    const source=local(root,base,ref,inputs)
    if (!source) return
    if (!documents.has(source)) {
      const text=read(source)
      documents.set(source,{text,lines:lineStarts(text)})
    }
    const {text,lines}=documents.get(source)
    const row=entry.originalLine, col=entry.originalColumn
    const offset=lines[row]+col
    if (!Number.isSafeInteger(offset) || col<0 || offset>=(lines[row+1] ?? text.length) ||
        !text.startsWith(name,offset) || /[\w$]/.test(text.charAt(offset+name.length))) return
    return {file:source,offset,line:row+1,column:col+1}
  }
}

// TS files that import Kotlin are initially checked against a synthetic
// declaration at the same path. Map its identifier back to the actual source
// before IDEA's live reference service has a linked program.
export function isolatedLocations(path,input,header,sourceMap) {
  const map=sourceMap && new SourceMap(JSON.parse(sourceMap))
  const source=normalize(input), starts=lineStarts(source)
  const file=ts.createSourceFile(path,header,ts.ScriptTarget.Latest)
  const edits=[]
  return {
    replaced(start,end,length) { edits.unshift({start,end,length}) },
    locate(offset,identifier) {
      if (!map || !identifier) return
      // Undo the Kotlin import replacements in the reverse order of edits.
      for (const edit of edits) {
        if (offset<edit.start) continue
        if (offset<edit.start+edit.length) return
        offset+=edit.end-edit.start-edit.length
      }
      const {line,character}=file.getLineAndCharacterOfPosition(offset)
      const entry=map.findEntry(line,character)
      if (entry.generatedLine!==line || entry.generatedColumn!==character) return
      const start=starts[entry.originalLine]+entry.originalColumn
      if (!Number.isSafeInteger(start) || !source.startsWith(identifier,start)) return
      return {file:path,offset:start,line:entry.originalLine+1,column:entry.originalColumn+1,identifier}
    }
  }
}

// One cache per TS analysis. Preserve separate overloads and merged declarations.
export function exportLocations(inputs=new Set(),isolated) {
  const maps=new Map(), lines=new Map()
  return (checker,exported)=>{
    const target=exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
    return (target.declarations ?? []).map(declaration=>{
      const file=declaration.getSourceFile()
      const token=declaration.name ?? declaration
      const start=token.getStart(file)
      const {line,character}=file.getLineAndCharacterOfPosition(start)
      const name=declaration.name?.getText(file)
      const path=normalizePath(file.fileName)
      const mapping=isolated?.get(path)
      if (mapping) return mapping.locate(start,name)
      if (!lines.has(file)) lines.set(file,file.text.includes("\r") ? lineStarts(normalize(file.text)) : null)
      const offset=lines.get(file)?.[line]
      const point={file:path,offset:offset===undefined ? start : offset+character,
        line:line+1,column:character+1,identifier:name}
      if (name && file.isDeclarationFile) {
        try {
          if (!maps.has(file)) {
            maps.set(file,undefined)
            maps.set(file,declarationMap(file,inputs))
          }
          point.source=maps.get(file)?.(line,character,name)
        } catch {
          // A missing or broken optional map must not break the import.
        }
      }
      return point
    }).filter(Boolean)
  }
}

// Direct members of the selected return type, not every reachable type in
// the package. Keep overload targets distinct and leave built-in prototypes
// and synthetic members to the language service.
export function resultLocations(program,checker,exported,locations) {
  const symbol=exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
  if (!symbol.valueDeclaration) return []
  const output=[]
  for (const signature of checker.getTypeOfSymbolAtLocation(symbol,symbol.valueDeclaration).getCallSignatures()) {
    const type=checker.getNonNullableType(signature.getReturnType())
    if (!(type.flags & ts.TypeFlags.Object) || checker.isArrayType(type)) continue
    for (const member of type.getProperties()) {
      for (const root of checker.getRootSymbols(member)) {
        if (root.name!==member.name || !root.declarations?.some(d=>d.name && ts.isIdentifier(d.name) &&
            !program.isSourceFileDefaultLibrary(d.getSourceFile()))) continue
        for (const point of locations(checker,root)) {
          if (point.identifier===member.name) output.push({member:member.name,...point})
        }
      }
    }
  }
  return output
}
