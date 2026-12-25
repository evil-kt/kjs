import { once } from "node:events"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads"
import { ScriptSnapshots } from "./snapshots.mjs"
import { createInference } from "./infer.mjs"
import { node, version, encodeTree } from "./type-ir.mjs"
import { checkerCall } from "./type-wire.mjs"
import { snapshotLibrary } from "./klib.mjs"
import { completeImport } from "./imports.mjs"

// The CLI and each trusted IDE project own separate inference workers.
export async function withInference(header, action, base, context) {
  const service = await startInference(header, base, context)
  try { return await action(service.endpoint) }
  finally { await service.close() }
}

// The Vite owner survives compiler replacement. Each socket and its .ir
// sidecar still describe exactly one immutable environment. A failed new
// compiler cannot change the old compiler's rows, requests or file versions.
export function inferenceHost() {
  let worker, sequence=0, closed=false
  const pending=new Map(), directories=new Set()
  function connect() {
    if (closed) throw Error("TypeScript inference host is closed")
    if (worker) return worker
    const thread=worker=new Worker(new URL(import.meta.url),{
      execArgv:[],workerData:{kjsInference:true}
    })
    const fail=error=>{
      if (thread!==worker) return
      worker=undefined
      for (const task of pending.values()) task.reject(error)
      pending.clear()
    }
    thread.on("error",fail)
    thread.once("exit",code=>fail(Error("TypeScript inference worker stopped: "+code)))
    thread.on("message",({id,value,error})=>{
      const task=pending.get(id)
      if (!task) return
      pending.delete(id)
      if (error) task.reject(error)
      else task.resolve(value)
    })
    return thread
  }
  function request(thread,data) {
    const id=++sequence
    return new Promise((resolve,reject)=>{
      if (thread!==worker || closed) return reject(Error("TypeScript inference worker is unavailable"))
      pending.set(id,{resolve,reject})
      try { thread.postMessage({id,...data}) }
      catch(error) { pending.delete(id); reject(error) }
    })
  }
  function remove(dir) {
    if (directories.delete(dir)) rmSync(dir,{force:true,recursive:true})
  }
  return {
    async open(header,base,context) {
      const thread=connect()
      const dir=mkdtempSync("/tmp/kjs-")
      directories.add(dir)
      const endpoint=join(dir,"ts.sock")
      const send=(op,data)=>request(thread,{op,endpoint,...data})
      try {
        const snapshots=await send("open",{header,base,context})
        return {endpoint,snapshots,versions:()=>send("versions"),async close(){
          if (!directories.has(dir)) return
          try { if (thread===worker && !closed) await send("release") }
          finally { remove(dir) }
        }}
      } catch(error) { remove(dir); throw error }
    },
    async close() {
      closed=true
      try { await worker?.terminate() }
      finally { for (const dir of directories) remove(dir) }
    }
  }
}

export async function startInference(header,base,context) {
  const host=inferenceHost()
  try {
    const session=await host.open(header,base,context)
    return {...session,close:()=>host.close()}
  } catch(error) { await host.close(); throw error }
}

if (!isMainThread && workerData?.kjsInference) {
  const snapshots=new ScriptSnapshots()
  const sessions=new Map()
  parentPort.on("message",async request=>{
    const {op,id,endpoint}=request
    try {
      let value
      if (op==="open") {
        const session=await listen(request,snapshots)
        sessions.set(endpoint,session)
        value=session.stats()
      } else {
        const session=sessions.get(endpoint)
        if (!session) throw Error("Unknown TypeScript inference session")
        if (op==="versions") value=session.versions()
        else if (op==="release") {
          sessions.delete(endpoint)
          await session.close()
        } else throw Error("Invalid inference host operation")
      }
      parentPort.postMessage({id,value})
    } catch(error) { parentPort.postMessage({id,error}) }
  })
}

async function listen({header,base,context,endpoint},snapshots) {
  let instance, server
  const clients = new Set()
  async function close() {
    for (const socket of clients) socket.destroy()
    if (server?.listening) await new Promise(resolve=>server.close(resolve))
    instance?.dispose()
  }
  try {
    // A pure KLIB consumer already has every declaration and rule it needs.
    // Leave the TS Program uncreated until an actual miss or an unsaved local
    // @JsSignature needs to be parsed. No producer source paths are reopened.
    const inference = () => instance ??= createInference(header,base,context,snapshots)
    const { environment = "main", fallback = "typescript", contracts = [], projectionModule = "", libraries = [] } = context ?? {}
    const { exactOptionalPropertyTypes = false, noUncheckedIndexedAccess } = context?.options ?? {}
    const plan = projectionModule && !header && !contracts.length && !context.roots?.length
      ? node("plan", version, node("definitions", noUncheckedIndexedAccess ? "unchecked" : ""))
      : inference().plan()
    const imports = Object.entries(context?.imports ?? {}).map(([pkg,alias])=>node("import",pkg,node("alias",alias)))
    const snapshot = node("snapshot", version, node("environment", environment, ...imports, ...(projectionModule ? [node("module", projectionModule)] : [])),
      node("fallback", fallback, node("exactOptional", exactOptionalPropertyTypes)),
      plan, ...contracts.map(s => node("contract", s, inference().contractPlan(s))), ...libraries.map(snapshotLibrary),
      ...(context?.bindings?.length ? [node("bindings","",...context.bindings)] : []))
    const payload = encodeTree(snapshot)
    const checksum = createHash("sha256").update(payload).digest("hex")
    writeFileSync(endpoint + ".ir", checksum + "\n" + payload, { mode: 0o600 })
    server = createServer(socket => {
      clients.add(socket)
      socket.once("close",()=>clients.delete(socket))
      socket.setTimeout(2500, () => socket.destroy())
      socket.on("error", () => socket.destroy())
      socket.setEncoding("utf8")
      let request = ""
      socket.on("data", chunk => {
        request += chunk
        if (request.length > 65536) return socket.destroy()
        if (!request.endsWith("\n")) return
        try {
          const input = JSON.parse(request)
          if (input.version !== version || input.environment !== environment) throw new Error("Mismatched TS snapshot")
          if (input.op === "imports") {
            const names = completeImport(context,input.name)
            socket.end(encodeTree(node("imports","",...names.map(name=>node("name",name,
              node("space",context.importLabels?.[input.name]?.[name.replaceAll("`","")] ?? ""))))))
            return
          }
          const compiler = inference()
          const result = input.op === "plan" ? compiler.contractPlan(input.signature) : checkerCall(compiler, input)
          socket.end(encodeTree(result))
        } catch (e) {
          socket.end(encodeTree(node("failure", e.message)))
        }
      })
    })
    server.listen(endpoint)
    await once(server,"listening")
    return {
      close,
      stats:()=>instance?.scripts.stats() ?? null,
      versions:()=>instance?.scripts.versions() ?? []
    }
  } catch(error) { await close(); throw error }
}
