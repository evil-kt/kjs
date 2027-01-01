import { basename,join,normalize,sep } from "node:path"
import ts from "typescript"

// Keep only an edit range and a weak link, never the text of every previous
// call in a long editor session. TypeScript uses UTF-16 offsets.
function snapshot(text, previous) {
  const next = ts.ScriptSnapshot.fromString(text)
  if (!previous) return next
  const old=previous.text
  let start=0, end=0
  const common=Math.min(old.length,text.length)
  while(start<common && old.charCodeAt(start)===text.charCodeAt(start)) start++
  while(end<common-start && old.charCodeAt(old.length-1-end)===text.charCodeAt(text.length-1-end)) end++
  const range=ts.createTextChangeRange(ts.createTextSpan(start,old.length-start-end),text.length-start-end)
  const changes=new WeakMap([[previous.snapshot,range]])
  next.getChangeRange=from=>changes.get(from)
  return next
}

function category(path) {
  const name=basename(path)
  if (/^(?:package-lock\.json|\.package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-(?:lock|workspace)\.yaml|bun\.lockb?)$/.test(name))
    return "lock"
  if (name.endsWith(".json")) return "config"
  if (path.includes(sep+"node_modules"+sep)) return "dependency"
  return /\.d\.[cm]?ts$/.test(name) ? "declaration" : "source"
}

// One file store per owner (a development session or standalone compiler).
// Readers pin their versions until disposed. Concurrent old and candidate
// compilers can share text, never a Program, checker, or inferred result.
export class ScriptSnapshots {
  #version = 0
  #files = new Map()
  #views = new Set()

  acquire(kind,file,text) {
    if (text===undefined) return
    const key=kind+"\0"+file
    const old=this.#files.get(key)
    if (old?.text===text) return old
    const entry={ key,kind,text,version:String(++this.#version),snapshot:snapshot(text,old) }
    this.#files.set(key,entry)
    return entry
  }

  open(base,context={},header="") {
    const view=new ScriptView(this,base,context,header,this.#version)
    this.#views.add(view)
    return view
  }

  release(view) {
    if (!this.#views.delete(view)) return
    // On failed replacement, revert to the versions pinned by the last
    // successful compiler. Evict files no longer reachable in any program.
    this.#files.clear()
    for(const active of this.#views)
      for(const record of active.records.values()) if (record) this.#files.set(record.key,record)
  }
}

class ScriptView {
  constructor(store,base,context,header,initial) {
    this.store=store
    this.initial=initial
    this.records=new Map()
    this.virtual=new Map(Object.entries(context.declarations ?? {}).map(([file,text])=>[normalize(file),text]))
    if (!base) return
    this.api=join(base,"__kjs_boundary__.d.ts")
    this.probe=join(base,"__kjs_call__.ts")
    this.virtual.set(this.api,header || "export {}")
    this.probeVersion=0
    this.change("")
    for (const file of context.snapshotInputs ?? []) this.entry(file)
  }

  // The call file belongs exclusively to this reader. Even when two
  // compilers use identical paths, their queries must not see one another.
  change(text) {
    if (text===this.call?.text) return
    this.call={text,version:String(++this.probeVersion),kind:"probe",snapshot:snapshot(text,this.call)}
  }

  entry(file) {
    // TypeScript 以正斜杠回查同一文件，快照键统一用系统路径。
    file=normalize(file)
    if (file===this.probe) return this.call
    if (this.records.has(file)) return this.records.get(file)
    const virtual=this.virtual.has(file)
    const kind=file===this.api?"boundary":virtual?"generated":category(file)
    const text=virtual?this.virtual.get(file):ts.sys.readFile(file)
    const data=this.store.acquire(kind,file,text)
    this.records.set(file,data)
    return data
  }

  getScriptSnapshot(file) { return this.entry(file)?.snapshot }
  getScriptVersion(file) { return this.entry(file)?.version ?? "missing" }
  readFile(file) { return this.entry(file)?.text }
  fileExists(file) {
    file=normalize(file)
    if (file===this.probe || this.virtual.has(file)) return true
    return this.records.has(file) ? !!this.records.get(file) : ts.sys.fileExists(file)
  }

  // Versions contain no source fragments. They are also useful when
  // testing rollback and invalidation across worker boundaries.
  versions() {
    return [...this.records].filter(([,record])=>record).map(([file,{kind,version}])=>({file,kind,version}))
  }

  stats() {
    const counts={created:0,reused:0}
    for (const data of this.records.values()) if (data)
      counts[Number(data.version)<=this.initial?"reused":"created"]++
    return counts
  }

  dispose() {
    this.store.release(this)
    this.records.clear()
    this.virtual.clear()
  }
}
