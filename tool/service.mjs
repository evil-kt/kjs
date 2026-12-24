import { once } from "node:events"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads"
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

export async function startInference(header, base, context) {
  const dir = mkdtempSync("/tmp/kjs-")
  const endpoint = join(dir, "ts.sock")
  const worker = new Worker(new URL(import.meta.url), {
    execArgv: [], workerData: { header, endpoint, base, context },
  })
  async function close() {
    await worker.terminate()
    rmSync(dir, { force: true, recursive: true })
  }
  try { await once(worker, "message") }
  catch (error) { await close(); throw error }
  return { endpoint, close }
}

if (!isMainThread && workerData?.endpoint) {
  const { header, endpoint } = workerData
  // A pure KLIB consumer already has every declaration and rule it needs.
  // Leave the TS Program uncreated until an actual miss or an unsaved local
  // @JsSignature needs to be parsed. No producer source paths are reopened.
  let instance
  const inference = () => instance ??= createInference(header, workerData.base, workerData.context)
  const { environment = "main", fallback = "typescript", contracts = [], projectionModule = "", libraries = [] } = workerData.context ?? {}
  const { exactOptionalPropertyTypes = false, noUncheckedIndexedAccess } = workerData.context?.options ?? {}
  const plan = projectionModule && !header && !contracts.length && !workerData.context.roots?.length
    ? node("plan", version, node("definitions", noUncheckedIndexedAccess ? "unchecked" : ""))
    : inference().plan()
  const imports = Object.entries(workerData.context?.imports ?? {}).map(([pkg,alias])=>node("import",pkg,node("alias",alias)))
  const snapshot = node("snapshot", version, node("environment", environment, ...imports, ...(projectionModule ? [node("module", projectionModule)] : [])),
    node("fallback", fallback, node("exactOptional", exactOptionalPropertyTypes)),
    plan, ...contracts.map(s => node("contract", s, inference().contractPlan(s))), ...libraries.map(snapshotLibrary))
  const payload = encodeTree(snapshot)
  const checksum = createHash("sha256").update(payload).digest("hex")
  writeFileSync(endpoint + ".ir", checksum + "\n" + payload, { mode: 0o600 })
  const server = createServer(socket => {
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
          const names = completeImport(workerData.context,input.name)
          socket.end(encodeTree(node("imports","",...names.map(name=>node("name",name)))))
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
  server.listen(endpoint, () => parentPort.postMessage("ready"))
}
