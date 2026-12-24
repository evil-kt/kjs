import { parentPort, workerData } from "node:worker_threads"
import { compileProject } from "./compile.mjs"

function report(err) {
  // Error's custom properties do not survive structured cloning.
  parentPort.postMessage({error:err instanceof Error ? err : new Error(String(err)),location:err?.location})
}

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
      catch (err) { report(err) }
    })
  })
} else {
  try { parentPort.postMessage({ result: await compileProject(workerData.root, workerData.options) }) }
  catch (err) { report(err) }
}
