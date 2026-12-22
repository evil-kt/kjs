import { normalizePath } from "vite"
import { readFileSync } from "node:fs"
import { compile, developmentSession } from "./index.mjs"
import { environmentsAt, matches, selectProject, sources } from "./project.mjs"

// A cached Kotlin module can still close over a changed TS implementation.
function reachesApi(modules, api) {
  const visited = new Set(modules)
  for (const mod of visited) {
    if (mod.file === api) return true
    for (const parent of mod.importers) visited.add(parent)
  }
  return false
}

function wrapper(name) {
  const linked = JSON.stringify("virtual:kjs-linked/" + name)
  return `
    import * as initial from ${linked}
    import { connect } from "virtual:kjs-hmr"
    import { nextTick } from "vue"
    export * from ${linked}
    if (import.meta.hot) {
      const update = connect(initial, globalThis.__VUE_HMR_RUNTIME__,
        reason => { console.info("[kjs] full reload", reason); location.reload() },
        name => console.info("[kjs] reload", name))
      import.meta.hot.accept(${linked}, next => {
        const rev = next?.__kjsRevision
        if (update(next) && rev?.timestamp) nextTick(() => {
          import.meta.hot.send("kjs:applied", { timestamp: rev.timestamp, mode: rev.mode })
        })
      })
    }
  `
}

export function kotlinJs(options = {}) {
  let graph, main
  const sessions = new Map(), builds = new Map()
  let tail = Promise.resolve()
  function rebuild(p, force, timestamp) {
    if (!["library", "application"].includes(p.kind)) throw new Error("No JS output in " + p.name)
    const next = tail.then(() => {
      if (!p.hmr || options.incremental === false) return compile(p.root, { force, dev: p.hmr, env: p.name })
      if (!sessions.has(p.name)) sessions.set(p.name, developmentSession(p.root, p.name))
      return sessions.get(p.name).build({ force, timestamp })
    })
    builds.set(p, next)
    tail = next.catch(() => {})
    return next
  }
  const relevant = (p, file) => [p, ...p.dependencies].some(item =>
    file.endsWith(".kt") ? matches(item, file) : item.api === file || sources(item, { allowEmpty: true }).scripts.includes(file))
  return {
    name: "kjs:kotlin-js",
    enforce: "pre",
    config: () => ({
      server: { watch: { ignored: ["**/.kjs/**", "**/.kjs-idea/**"] } },
      optimizeDeps: { exclude: ["virtual:kotlin", "virtual:kjs-api", "virtual:kjs-linked", "virtual:kjs-hmr"] },
    }),
    configResolved(config) {
      graph = environmentsAt(config.root, { dev: config.command === "serve" && !config.isPreview })
      main = selectProject(graph, options.env)
    },
    async buildStart() {
      await rebuild(main, options.force)
      for (const p of graph) for (const path of [...p.roots, ...p.watches]) this.addWatchFile(path)
    },
    async closeBundle() {
      await tail
      await Promise.all([...sessions.values()].map(session => session.close()))
      sessions.clear()
      builds.clear()
    },
    async resolveId(id) {
      if (id === "virtual:kjs-hmr") return "\0virtual:kjs-hmr"
      const match = /^virtual:(kotlin|kjs-linked|kjs-api)(?:\/([\w-]+))?$/.exec(id)
      if (!match) return
      const p = match[2] ? selectProject(graph, match[2]) : main
      if (match[1] === "kjs-api") return p.api && normalizePath(p.api)
      await (builds.get(p) ?? rebuild(p, options.force))
      return match[1] === "kotlin" && p.hmr ? "\0virtual:kotlin/" + p.name : normalizePath(p.js)
    },
    load(id) {
      if (id === "\0virtual:kjs-hmr") return readFileSync(new URL("./hmr-client.mjs", import.meta.url), "utf8")
      if (id.startsWith("\0virtual:kotlin/")) return wrapper(id.split("/")[1])
    },
    configureServer(server) {
      server.ws.on("kjs:applied", ({ timestamp, mode } = {}) => {
        if (Number.isSafeInteger(timestamp) && ["text", "incremental", "cold"].includes(mode)) {
          console.log("[kjs] " + mode + " Vite → Vue DOM → ack " + (Date.now() - timestamp) + " ms")
        }
      })
      server.watcher.add(graph.flatMap(p => [...p.roots, ...p.watches]))
      const onTreeChange = file => {
        if (!file.endsWith(".kt")) return
        const targets = [...builds.keys()].filter(p => relevant(p, file))
        if (!targets.length) return
        Promise.all(targets.map(p => rebuild(p, false))).then(() => {
          server.moduleGraph.invalidateAll()
          server.ws.send({ type: "full-reload" })
        }).catch(error => server.ws.send({ type: "error", err: { message: error.message, stack: "" } }))
      }
      server.watcher.on("add", onTreeChange).on("unlink", onTreeChange)
    },
    async handleHotUpdate({ file, server, modules, timestamp }) {
      if (graph.some(p => p.watches.includes(file))) {
        await server.restart()
        return []
      }
      if (!/\.(kt|m?[jt]sx?)$/.test(file)) return
      const updated = new Set(modules)
      for (const p of builds.keys()) {
        if (!relevant(p, file)) continue
        const { changed, changedModules = [] } = await rebuild(p, false, timestamp)
        if (p.hmr && p.api && !file.endsWith(".kt") && (file === p.api || reachesApi(modules, p.api))) {
          server.moduleGraph.invalidateAll()
          server.ws.send({ type: "full-reload" })
          return []
        }
        if (!changed) continue
        const kotlin = server.moduleGraph.getModuleById(normalizePath(p.js))
        if (!kotlin) {
          server.ws.send({ type: "full-reload" })
          return []
        }
        updated.add(kotlin)
        for (const path of changedModules) {
          const module = server.moduleGraph.getModuleById(normalizePath(path))
          if (module) updated.add(module)
        }
      }
      return [...updated]
    },
  }
}
