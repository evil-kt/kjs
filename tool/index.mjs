import { Worker } from "node:worker_threads"
import { resolve } from "node:path"
import { provision, cacheRoot } from "../lib/toolchain.js"
import { environmentsAt, selectProject, supportsResidentCompiler } from "./project.mjs"
import { pluginDir } from "./compiler.mjs"

export { environmentsAt, projectAt } from "./project.mjs"

export async function setup(root = ".", { env, prefetchOnly = false } = {}) {
  const graph = environmentsAt(root)
  const target = selectProject(graph, env)
  let selected
  for (const p of env ? [...target.dependencies, target] : graph) {
    const tools = await provision({ ...p.tools, moduleLibraries: [] })
    if (!prefetchOnly && tools.projection && (tools.includeStdlib || p.api || Object.keys(p.npm).length || p.hmr || tools.hmr)) {
      await pluginDir(tools)
      if (tools.hmr && supportsResidentCompiler(tools.kotlinVersion)) await pluginDir(tools, true)
    }
    if (p === target) selected = tools
    console.log("[kjs] " + p.name + " Kotlin " + tools.kotlinVersion + " ready in " + cacheRoot)
  }
  return selected
}

// Vite serializes requests. Keep both the JVM and the TS language service
// alive for the lifetime of the server, outside its HTTP event loop.
export function developmentSession(root, env) {
  const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
    execArgv: [], workerData: { root: resolve(root), live: true, env },
  })
  let current, failure
  const stopped = new Promise(resolve => worker.once("exit", code => {
    failure ??= new Error("Incremental compiler stopped: " + code)
    current?.reject(failure)
    resolve()
  }))
  worker.on("error", error => { failure = error })
  worker.on("message", ({ result, error, location, typeInputs }) => {
    if (error) current.reject(Object.assign(error,{location,typeInputs}))
    else current.resolve(result)
    current = undefined
  })
  return {
    build(options = {}) {
      return new Promise((resolve, reject) => {
        if (failure) return reject(failure)
        if (current) return reject(new Error("Concurrent development build"))
        current = { resolve, reject }
        worker.postMessage(options)
      })
    },
    close() { worker.postMessage(null); return stopped },
  }
}

// KSP and the JVM run in an isolated worker so Vite can continue serving
// the last good bundle while a Kotlin rebuild is in progress.
export function compile(root = ".", options = {}) {
  return new Promise((accept, reject) => {
    const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
      execArgv: [], workerData: { root: resolve(root), options },
    })
    worker.once("message", ({ error, result, location, typeInputs }) => error ? reject(Object.assign(error,{location,typeInputs})) : accept(result))
    worker.once("error", reject)
    worker.once("exit", code => reject(new Error("Build worker exited before returning output: " + code)))
  })
}
