import {publicSignature} from "./export-values.mjs"
import {spawn} from "node:child_process"
import {basename,delimiter} from "node:path"
import {createInterface} from "node:readline"

// One lazily started JVM per active environment. Never link project JARs
// against the IDE's plugin loader or pass PSI/analysis objects to Node.
function bridge(tools,classpath) {
  let child, sequence=0
  const pending=new Map()
  function stop(error) {
    child?.kill()
    child=undefined
    for (const {reject} of pending.values()) reject(error)
    pending.clear()
  }
  function start() {
    if (!classpath) throw Error("The IDE did not provide the editor bridge")
    const runtime=tools.compiler.filter(file=>/^kotlin-(?:stdlib|reflect)-[0-9]/.test(basename(file)))
    const cp=[classpath,...runtime,...tools.processors].join(delimiter)
    const proc=spawn(process.env.KJS_EDITOR_JAVA ?? tools.java,["-cp",cp,"dev.kjs.query.EditorBridge"],{stdio:["pipe","pipe","pipe"]})
    let detail=""
    proc.stderr.setEncoding("utf8").on("data",text=>{detail=(detail+text).slice(-700)})
    child=proc
    const fail=e=>{ if (child===proc) stop(e) }
    proc.on("error",fail)
    proc.stdin.on("error",fail)
    proc.on("close",code=>fail(Error("Editor JVM exited ("+code+") "+detail)))
    createInterface({input:proc.stdout}).on("line",line=>{
      if (child!==proc) return
      try {
        const reply=JSON.parse(line)
        const out=pending.get(reply.id)
        if (!out) return
        pending.delete(reply.id)
        if (reply.error) out.reject(Error(reply.error))
        else out.resolve(reply.value)
      } catch(e) { fail(e) }
    })
  }
  return {
    async invoke(owner,method,data) {
      if (!child) start()
      const id=++sequence
      const payload=JSON.stringify({id,owner,method,data})
      let timer
      try {
        return await new Promise((resolve,reject)=>{
          pending.set(id,{resolve,reject})
          timer=setTimeout(()=>stop(Error("Editor JVM timed out")),15000)
          child.stdin.write(payload+"\n")
        })
      } finally { clearTimeout(timer); pending.delete(id) }
    },
    close(){stop(Error("Editor service closed"))}
  }
}

export function editorPlugins(project,tools,classpath) {
  const plugins=project.imports.plugins.filter(p=>p.editor)
  if (!plugins.length) return
  const annotations=new Set(), calls=new Set(),projectionAnnotations=new Set()
  const providerOrigin=name=>project.bindingOrigins?.has(name)?name+" in "+project.bindingOrigins.get(name):name
  for (const {name,editor} of plugins) {
    if (editor.version!==1 || typeof editor.project!=="function" || !Array.isArray(editor.annotations) ||
        !Array.isArray(editor.callAnnotations ?? [])) throw Error("Invalid editor provider "+providerOrigin(name)+" (expected API 1, received "+editor.version+")")
    if (!Array.isArray(editor.projectionAnnotations??[])) throw Error("Invalid projection annotations in "+providerOrigin(name))
    for (const key of editor.projectionAnnotations??[]) {
      if (typeof key!=="string" || !editor.annotations.includes(key) || /^(kotlin|dev\.kjs)\./.test(key))
        throw Error("Invalid projection annotation in "+providerOrigin(name))
      projectionAnnotations.add(key)
    }
    for (const [names,target] of [[editor.annotations,annotations],[editor.callAnnotations ?? [],calls]])
      for (const key of names) {
        if (typeof key!=="string" || !/^[\w.]+$/.test(key)) throw Error("Invalid editor annotation in "+providerOrigin(name))
        target.add(key)
      }
  }
  const worker=bridge(tools,classpath)
  return {
    config:{annotations:[...annotations],callAnnotations:[...calls],plugins:plugins.map(p=>p.name),
      ...projectionAnnotations.size?{projectionAnnotations:[...projectionAnnotations]}:{}},
    async project(snapshot,signal) {
      const projected=[],names=new Set()
      const files=[],diagnostics=[],links=[],owners=new Map(),anchors=new Set()
      for (const owner of snapshot.classes) for (const cls of [owner,...(owner.nested ?? [])]) {
        anchors.add(cls.anchor)
        for(const p of cls.properties ?? []) {
          anchors.add(p.anchor)
          if (p.delegate) anchors.add(p.delegate.anchor)
        }
        for (const method of cls.methods ?? []) anchors.add(method.anchor)
      }
      for(const call of snapshot.calls ?? []) {
        anchors.add(call.anchor)
        for(const arg of call.arguments ?? []) {
          anchors.add(arg.anchor)
          if (arg.nameAnchor!=null) anchors.add(arg.nameAnchor)
        }
      }
      const valid=n=>Number.isSafeInteger(n) && n>=0 && anchors.has(n)
      for (const plugin of plugins) {
        signal.throwIfAborted()
        let result
        try { result=await plugin.editor.project(snapshot,{invoke:worker.invoke,signal}) }
        catch(error) {
          if(signal.aborted || !project.bindingOrigins?.has(plugin.name))throw error
          throw Error("Editor provider "+providerOrigin(plugin.name)+" failed: "+error.message,{cause:error})
        }
        if (result?.exports!==undefined) {
          const values=result.exports.map(({owner,name,type})=>{
            const source=snapshot.classes.find(c=>c.anchor===owner)
            if (!source || names.has(name)) throw Error("Invalid projected export "+name+" from "+plugin.name)
            names.add(name)
            return {owner,name,declaration:publicSignature(plugin.name,name,source.name,type)}
          })
          projected.push({plugin:plugin.name,values})
        }
        for (const file of result?.files ?? []) {
          const owner=snapshot.classes.find(c=>c.anchor===file.owner)
          const names=xs=>Array.isArray(xs) && xs.every(n=>typeof n==="string" && n && !/[.\\/<>\0]/.test(n))
          if (!owner || owner.package!==file.package || /[\\/\0]/.test(file.package) ||
              typeof file.file!=="string" || !/^[\w.-]+\.kt$/.test(file.file) || typeof file.source!=="string" ||
              !names(file.callables) || !names(file.classifiers) || !Object.values(file.origins ?? {}).every(valid))
            throw Error("Invalid editor declaration from "+providerOrigin(plugin.name))
          const key=file.package+"/"+file.file
          if (owners.has(key)) throw Error("Conflicting virtual declaration "+key+" from "+owners.get(key)+" and "+providerOrigin(plugin.name))
          owners.set(key,providerOrigin(plugin.name))
          files.push(file)
        }
        for (const link of result?.links ?? []) {
          if (!valid(link.from) || !valid(link.to)) throw Error("Invalid navigation anchor from "+providerOrigin(plugin.name))
          links.push(link)
        }
        for (const item of result?.diagnostics ?? []) {
          if (!valid(item.anchor) || typeof item.message!=="string" || typeof item.code!=="string" ||
              ![undefined,"ERROR","WARNING"].includes(item.severity))
            throw Error("Invalid editor diagnostic from "+providerOrigin(plugin.name))
          diagnostics.push({...item,plugin:plugin.name})
        }
      }
      return {files,diagnostics,links,...projected.length?{projected}:{}}
    },
    close:()=>worker.close()
  }
}

// Coalesce successive edits per module. A late success or failure cannot
// replace a newer snapshot, even when the provider ignores cancellation.
export function editorChannel(messages,send,providers) {
  const queues=new Map()
  let closed=false
  async function drain(name,queue) {
    while (!closed && queue.next) {
      const {snapshot,revision}=queue.next
      queue.next=null
      const active=queue.active=new AbortController()
      const reply={event:"editor",module:name,revision}
      try {
        const result=await providers.get(name).project(snapshot,active.signal)
        if (!closed && !active.signal.aborted) send({...reply,...result})
      } catch(error) {
        if (!closed && !active.signal.aborted) send({...reply,error:String(error.message ?? error)})
      } finally { queue.active=null }
    }
  }
  function receive(line) {
    let data
    try {data=JSON.parse(line)} catch {return}
    if (data.event!=="editor" || !Number.isSafeInteger(data.revision) || !providers.has(data.module)) return
    const name=data.module
    if (!queues.has(name)) queues.set(name,{latest:-1})
    const q=queues.get(name)
    if (data.revision<=q.latest) return
    q.latest=data.revision
    q.next=data
    if (q.active) q.active.abort()
    else void drain(name,q)
  }
  messages.on("line",receive)
  return { close() {
    closed=true
    messages.off("line",receive)
    for (const q of queues.values()) q.active?.abort()
    for (const provider of providers.values()) provider.close()
  }}
}
