import { once } from "node:events"
import { createHash, randomBytes } from "node:crypto"
import { closeSync, constants, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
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
export function inferenceHost({queryTimeoutMs=2500}={}) {
  let worker, sequence=0, closed=false
  const pending=new Map(), directories=new Set(), local=new Map()
  const counters={workers:0,queries:0,joined:0,cancelled:0}
  function connect() {
    if (closed) throw Error("TypeScript inference host is closed")
    if (worker) return worker
    const thread=worker=new Worker(new URL(import.meta.url),{
      execArgv:[],workerData:{kjsInference:true}
    })
    counters.workers++
    const fail=error=>{
      if (thread!==worker) return
      worker=undefined
      for (const task of pending.values()) task.reject(error)
      pending.clear()
    }
    thread.on("error",fail)
    thread.once("exit",code=>fail(Error("TypeScript inference worker stopped: "+code)))
    thread.on("message",({id,value,error})=>{
      if (thread!==worker) return
      const task=pending.get(id)
      if (!task) return
      pending.delete(id)
      if (error) task.reject(error)
      else task.resolve(value)
    })
    return thread
  }
  function request(thread,data,signal) {
    const id=++sequence
    const cancel=()=>{
      const task=pending.get(id)
      if (task && pending.delete(id)) task.reject(signal.reason)
    }
    return new Promise((resolve,reject)=>{
      if (thread!==worker || closed) return reject(Error("TypeScript inference worker is unavailable"))
      pending.set(id,{resolve,reject})
      signal?.addEventListener("abort",cancel,{once:true})
      try { thread.postMessage({id,...data}) }
      catch(error) { pending.delete(id); reject(error) }
    }).finally(()=>signal?.removeEventListener("abort",cancel))
  }
  function remove(dir) {
    if (directories.delete(dir)) rmSync(dir,{force:true,recursive:true})
  }
  return {
    stats:()=>({...counters}),
    async open(header,base,context) {
      if (closed) throw Error("TypeScript inference host is closed")
      let thread
      // Unix 套接字路径有长度限制，Windows 使用用户临时目录内的连接信息。
      const dir=mkdtempSync(process.platform==="win32" ? join(tmpdir(),"kjs-") : "/tmp/kjs-")
      directories.add(dir)
      const endpoint=join(dir,"ts.sock")
      const send=(op,data)=>request(thread,{op,endpoint,...data})
      try {
        let snapshots=null
        if (hasLocalPlan(header,context)) {
          // The JVM reads this snapshot directly. Keep an idle endpoint for
          // late signatures, but do not create a worker or a checker yet.
          const seed=structuredClone({header,base,context,endpoint})
          const active=new Map()
          const session=await listen(seed,undefined,async (input,client)=>{
            if (!directories.has(dir)) throw Error("TypeScript inference session closed")
            const key=JSON.stringify(input)
            let job=active.get(key)
            if (job) counters.joined++
            else {
              const current=connect()
              const initialize=thread!==current
              thread=current
              counters.queries++
              const controller=new AbortController()
              const answer=request(thread,{op:"query",endpoint,input,seed:initialize ? seed : undefined},controller.signal)
              job={answer,controller,readers:0}
              active.set(key,job)
            }
            // A cancelled editor read must not cancel a CLI reader sharing
            // the same answer. Retire the request id with its last reader.
            job.readers++
            const cancel=()=>{
              counters.cancelled++
              if (--job.readers===0 && active.get(key)===job) {
                active.delete(key)
                job.controller.abort()
              }
            }
            client.addEventListener("abort",cancel,{once:true})
            try { return await job.answer }
            finally {
              client.removeEventListener("abort",cancel)
              if (active.get(key)===job) active.delete(key)
            }
          },queryTimeoutMs)
          if (closed) {
            await session.close()
            throw Error("TypeScript inference host is closed")
          }
          local.set(dir,session)
        } else {
          thread=connect()
          snapshots=await send("open",{header,base,context})
        }
        return {endpoint,snapshots,versions:async()=>thread ? send("versions") : [],async close(){
          if (!directories.has(dir)) return
          const session=local.get(dir)
          local.delete(dir)
          try {
            await session?.close()
            if (thread && thread===worker && !closed) await send("release")
          }
          finally { remove(dir) }
        }}
      } catch(error) { remove(dir); throw error }
    },
    async close() {
      closed=true
      try {
        await Promise.all([worker?.terminate(), ...[...local.values()].map(s=>s.close())])
        local.clear()
      }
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
      } else if (op==="query") {
        if (request.seed) sessions.set(endpoint,checkerSession(request.seed,snapshots))
        const session=sessions.get(endpoint)
        if (!session) throw Error("Unknown TypeScript inference session")
        value=session.evaluate(request.input)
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

function hasLocalPlan(header,context) {
  return !!context?.projectionModule && !header && !context.contracts?.length && !context.roots?.length
}

function checkerSession({header,base,context},snapshots) {
  let instance
  const inference = () => instance ??= createInference(header,base,context,snapshots)
  return {
    inference,
    evaluate(input) {
      const compiler=inference()
      return input.op==="plan" ? compiler.contractPlan(input.signature) : checkerCall(compiler,input)
    },
    stats:()=>instance?.scripts.stats() ?? null,
    versions:()=>instance?.scripts.versions() ?? [],
    close:()=>instance?.dispose()
  }
}

// Windows CRT 的 _O_TEMPORARY (libuv UV_FS_O_TEMPORARY) 未由 fs.constants 导出。
// 宿主异常退出时也由系统在最后一个句柄关闭后删除连接凭证和声明快照。
const windowsTemporary = 0x0040

async function listen(data,snapshots,query,queryTimeoutMs) {
  const {header,context,endpoint}=data
  const checker=checkerSession(data,snapshots)
  let server
  const clients = new Set()
  const handles = []
  function save(path, content) {
    if (process.platform !== "win32") return writeFileSync(path,content,{mode:0o600})
    const fd=openSync(path,constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | windowsTemporary,0o600)
    handles.push(fd)
    writeFileSync(fd,content)
  }
  async function close() {
    try {
      for (const socket of clients) socket.destroy()
      if (server?.listening) await new Promise(resolve=>server.close(resolve))
      checker.close()
    } finally {
      while (handles.length) closeSync(handles.pop())
    }
  }
  try {
    // A pure KLIB consumer already has every declaration and rule it needs.
    // Leave the TS Program uncreated until an actual miss or an unsaved local
    // @JsSignature needs to be parsed. No producer source paths are reopened.
    const {inference}=checker
    const { environment = "main", fallback = "typescript", contracts = [], projectionModule = "", libraries = [] } = context ?? {}
    const { exactOptionalPropertyTypes = false, noUncheckedIndexedAccess } = context?.options ?? {}
    const plan = hasLocalPlan(header,context)
      ? node("plan", version, node("definitions", noUncheckedIndexedAccess ? "unchecked" : ""))
      : inference().plan()
    const imports = Object.entries(context?.imports ?? {}).map(([pkg,alias])=>node("import",pkg,node("alias",alias)))
    const snapshot = node("snapshot", version, node("environment", environment, ...imports, ...(projectionModule ? [node("module", projectionModule)] : [])),
      node("fallback", fallback, node("exactOptional", exactOptionalPropertyTypes)),
      plan, ...contracts.map(s => node("contract", s, inference().contractPlan(s))), ...libraries.map(snapshotLibrary),
      ...(context?.bindings?.length ? [node("bindings","",...context.bindings)] : []))
    const payload = encodeTree(snapshot)
    const checksum = createHash("sha256").update(payload).digest("hex")
    save(endpoint + ".ir", checksum + "\n" + payload)
    // Windows 上 Node 的本地管道与 JVM 的 Unix 域套接字不互通。
    // 每个编译会话独立监听回环地址，先校验随机凭证，再处理原有协议。
    const prefix=process.platform==="win32" ? randomBytes(32).toString("hex")+" " : ""
    server = createServer(socket => {
      clients.add(socket)
      const client=new AbortController()
      socket.once("close",()=>{
        clients.delete(socket)
        client.abort()
      })
      const idle=()=>socket.destroy()
      socket.setTimeout(2500,idle)
      socket.on("error", () => socket.destroy())
      socket.setEncoding("utf8")
      let request = ""
      socket.on("data", async function receive(chunk) {
        request += chunk
        if (request.length > 65536 + prefix.length) return socket.destroy()
        if (!request.endsWith("\n")) return
        if (!request.startsWith(prefix)) return socket.destroy()
        // One request per connection. Keep reading EOF so that an editor
        // disconnect is observed while the worker is still computing.
        socket.off("data",receive)
        let timer
        try {
          const input = JSON.parse(request.slice(prefix.length))
          if (input.version !== version || input.environment !== environment) throw new Error("Mismatched TS snapshot")
          if (input.op === "imports") {
            const names = completeImport(context,input.name)
            socket.end(encodeTree(node("imports","",...names.map(name=>node("name",name,
              node("space",context.importLabels?.[input.name]?.[name.replaceAll("`","")] ?? ""))))))
            return
          }
          if (query) {
            socket.setTimeout(0)
            timer=setTimeout(()=>{
              client.abort()
              if (!socket.destroyed) socket.end(encodeTree(node("failure","TS query timed out")))
            },queryTimeoutMs)
          }
          const result = query ? await query(input,client.signal) : checker.evaluate(input)
          if (!socket.destroyed && !client.signal.aborted) socket.end(encodeTree(result))
        } catch (e) {
          if (!socket.destroyed && !client.signal.aborted) socket.end(encodeTree(node("failure", e.message)))
        } finally { clearTimeout(timer) }
      })
    })
    server.listen(prefix ? {host:"127.0.0.1",port:0} : endpoint)
    await once(server,"listening")
    if (prefix) save(endpoint,server.address().port+" "+prefix.trim())
    return {close,stats:checker.stats,versions:checker.versions}
  } catch(error) { await close(); throw error }
}
