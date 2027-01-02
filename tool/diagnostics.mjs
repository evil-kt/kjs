import { readFileSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { sources } from "./project.mjs"

const plugin = "kjs:kotlin-js"

// The non-resident compiler, KSP and TypeScript CLI still use text output.
// Never use a file named in a diagnostic to read arbitrary server files.
function parse(text) {
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^(?:e: |error: )?(?:\[ksp\] )?/,"")
    const ts = /^(.+\.[cm]?[jt]sx?)\((\d+),(\d+)\):\s*error (TS\d+: .+)$/.exec(line)
    const match = ts ?? /^(.+\.kts?):(\d+):(\d+):?\s+(?:error:\s*)?(.+)$/.exec(line)
    if (match) return {file:match[1],line:+match[2],column:+match[3],message:match[4]}
  }
}

function sourceFile(project, path) {
  const file = path.startsWith("file:") ? fileURLToPath(path) : path
  const {kotlin,scripts} = sources(project,{allowEmpty:true})
  const inputs = new Set([...kotlin,...scripts])
  for (const source of project.virtualSources?.values() ?? []) inputs.add(source.host)
  for (const candidate of new Set([resolve(project.root,file),resolve(file)])) {
    if (!inputs.has(candidate)) continue
    const real = realpathSync(candidate)
    const rel = relative(project.root,real)
    if (rel === ".." || rel.startsWith(".."+sep) || isAbsolute(rel) || real !== candidate || !statSync(real).isFile()) continue
    return real
  }
}

function frame(lines, index, offset, width) {
  const start = Math.max(0,index-2), end = Math.min(lines.length,index+3)
  const digits = String(end).length
  const result = []
  for (let i=start; i<end; i++) {
    const text = lines[i]
    const left = i === index ? Math.max(0,offset-100) : 0
    const prefix = left ? "…" : ""
    const code = prefix+text.slice(left,left+240)+(text.length>left+240?"…":"")
    result.push((i===index?"> ":"  ")+String(i+1).padStart(digits)+" | "+code)
    if (i===index) {
      const padding = code.slice(0,offset-left+prefix.length).replace(/[^\t]/g," ")
      result.push(" ".repeat(digits+3)+"| "+padding+"^".repeat(Math.min(120,width)))
    }
  }
  return result.join("\n")
}

export function viteDiagnostic(project, error) {
  const text = stripVTControlCharacters(error?.message ?? String(error)).replace(/\r\n?/g,"\n").trim()
  const info = error.location ?? parse(text)
  const fallback = {plugin,message:text.replace(/\n\s+at [\s\S]*$/,"").slice(0,4096),stack:""}
  if (!info) return fallback
  try {
    const file = sourceFile(project, info.file)
    if (!file) return fallback
    const lines = readFileSync(file,"utf8").split(/\r\n?|\n/)
    const line = info.line, column = info.column
    const current = lines[line-1]
    if (current === undefined || !Number.isSafeInteger(column) || column < 1 || column > current.length+1) return fallback
    const width = info.endLine===line && info.endColumn>column ? info.endColumn-column :
      current.slice(column-1).match(/^[\p{L}\p{N}_]+/u)?.[0].length || 1
    return {plugin,id:file,loc:{file,line,column},message:stripVTControlCharacters(info.message),
      frame:stripVTControlCharacters(frame(lines,line-1,column-1,width)),stack:""}
  } catch {
    // The file can disappear between K2 reporting an error and publication.
    return fallback
  }
}

// The latest failed environment owns the visible overlay. The browser asks
// for its current value on startup, including when the first build failed
// before any WebSocket client was connected.
export function diagnostics() {
  const errors = new Map()
  let server
  function show(channel) {
    const err = [...errors.values()].at(-1)
    if (err) channel.send({type:"error",err})
  }
  return {
    connect(vite) {
      server = vite
      server.ws.on("kjs:diagnostics", (data,client)=>{
        if (errors.size) show(client)
        else if (data?.waiting) client.send({type:"full-reload"})
      })
    },
    locations: () => [...errors.values()].map(e=>e.loc).filter(Boolean),
    failed: p=>errors.has(p),
    report(p,error) {
      const err = viteDiagnostic(p,error)
      errors.delete(p)
      errors.set(p,err)
      if (server) {
        const at = err.loc ? " "+relative(p.root,err.id)+":"+err.loc.line+":"+err.loc.column : ""
        server.config.logger.error("[kjs]"+at+" "+err.message+(err.frame?"\n"+err.frame:""))
        show(server.ws)
      }
    },
    recovered(p) {
      if (!errors.delete(p) || !server) return
      if (errors.size) show(server.ws)
      else server.ws.send({type:"custom",event:"kjs:recovered",data:{}})
    },
    clear() { errors.clear(); server = undefined }
  }
}
