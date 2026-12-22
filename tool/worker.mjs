import { parentPort, workerData } from "node:worker_threads"
import { compileProject } from "./compile.mjs"

if (workerData.live) {
  const { developmentCompiler } = await import("./incremental.mjs")
  const session = developmentCompiler(workerData.root, workerData.env)
  let pending = Promise.resolve()
  parentPort.on("message", options => {
    pending = pending.then(async () => {
      if (!options) {
        await session.close()
        parentPort.close()
        return
      }
      try { parentPort.postMessage({ result: await session.build(options) }) }
      catch (err) { parentPort.postMessage({ error: err.stack ?? err.message }) }
    })
  })
} else {
  try { parentPort.postMessage({ result: await compileProject(workerData.root, workerData.options) }) }
  catch (err) { parentPort.postMessage({ error: err.stack ?? err.message }) }
}
