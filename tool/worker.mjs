import { parentPort, workerData } from "node:worker_threads"
import { compileProject } from "./compile.mjs"

// A failed first build has no published JS or module graph. Carry the
// consulted type inputs separately from the diagnostic in both cases.
const inputs = new Set()
const watch = workerData.live || workerData.options?.watchInputs
  ? files=>{ for (const file of files) inputs.add(file) } : undefined
async function run(build) {
  inputs.clear()
  try {
    const result=await build()
    if (inputs.size) result.typeInputs=[...inputs]
    parentPort.postMessage({result})
    return result?.warmKey
  } catch (err) {
    parentPort.postMessage({error:err instanceof Error ? err : new Error(String(err)),
      location:err?.location,typeInputs:[...inputs]})
  }
}

if (workerData.live) {
  const { developmentCompiler } = await import("./incremental.mjs")
  const session = developmentCompiler(workerData.root, workerData.env, watch)
  let pending = Promise.resolve()
  parentPort.on("message", options => {
    pending = pending.then(async () => {
      if (!options) {
        await session.close()
        parentPort.close()
        return
      }
      const warmKey = await run(()=>session.build(options))
      if (warmKey) {
        // 消息队列保持串行。预热失败时下一个编辑重新检查，不能向客户端发送第二次回执。
        try { await session.build({ ...options, warmKey }) }
        catch (error) {
          // build 已释放失败的编译器。保留宿主，排队的编辑还需要打开新的推断会话。
          console.warn("[kjs] 预热失败，下次编辑将重试", error.message)
        }
      }
    })
  })
} else {
  await run(()=>compileProject(workerData.root, workerData.options, watch))
}
