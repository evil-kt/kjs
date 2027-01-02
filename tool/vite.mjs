import { normalizePath } from "vite"
import { readFileSync, realpathSync, statSync, watchFile, unwatchFile } from "node:fs"
import { basename, dirname, join, relative } from "node:path"
import { compile, developmentSession } from "./index.mjs"
import { environmentsAt, affectedEnvironments, matches, selectProject, sources, isGenerated } from "./project.mjs"
import { componentExports, componentModule, factoryModule } from "./file-modules.mjs"
import { kotlinImports, importError } from "./imports.mjs"
import { bindingPlugins } from "./bindings.mjs"
import { kotlinInputs, kotlinText, virtualChange, virtualPath, virtualPrefix } from "./virtual-sources.mjs"
import { diagnostics } from "./diagnostics.mjs"
import { editorMiddleware } from "./idea-navigation.mjs"
import { scriptRoots } from "./script-hmr.mjs"

// A cached Kotlin module can still close over a changed TS implementation.
function reachesApi(modules, api) {
  const visited = new Set(modules)
  for (const mod of visited) {
    if (mod.file === api) return true
    for (const parent of mod.importers) visited.add(parent)
  }
  return false
}

function registration(name, graph) {
  const files = Object.fromEntries(Object.entries(graph.components).map(([key,value])=>[key,value.file]))
  return `import * as initial from "virtual:kjs-components/${name}"
    import { install } from "virtual:kjs-file-hmr"
    if (import.meta.hot) install(${JSON.stringify(graph.scope)},initial,${JSON.stringify(files)},globalThis.__VUE_HMR_RUNTIME__)`
}

// Narrow only the first hop. Vite still walks all subsequent importers
// and selects, groups and delivers the actual HMR boundaries. An unknown
// consumer (JS, an explicit accept, a query variant, etc.) keeps the
// ordinary whole-module path.
export function memberRoots(moduleGraph, impact, timestamp) {
  if (!impact?.exclude.length) return
  const provider = normalizePath(impact.provider)
  const modules = moduleGraph.getModulesByFile(provider)
  if (modules?.size !== 1) return
  const [source] = modules
  if (source.id !== provider || source.isSelfAccepting || source.acceptedHmrExports) return
  const include = new Set(impact.include.map(normalizePath))
  const exclude = new Set(impact.exclude.map(normalizePath))
  const affected = [], skipped = []
  for (const importer of source.importers) {
    if (!importer.id || importer.acceptedHmrDeps.has(source)) return
    if (include.has(importer.id)) affected.push(importer)
    else if (exclude.has(importer.id)) skipped.push(importer.id)
    else return
  }
  if (!skipped.length) return
  for (const id of include) {
    const mod = moduleGraph.getModuleById(id)
    if (mod && !source.importers.has(mod)) return
  }
  // The new importers must fetch this version, even on a body-only edit
  // where the importer's on-disk JS did not change.
  moduleGraph.invalidateModule(source,new Set(),timestamp,true)
  return {affected,skipped}
}

function wrapper(name, graph) {
  const linked = JSON.stringify("virtual:kjs-linked/" + name)
  if (graph) {
    return (graph.registry ? `import "virtual:kjs-register/${name}"\n` : "") + `export * from ${linked}`
  }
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
  let graph, main, dev, aliasRules, resolveAlias
  async function resolveImports(p) {
    const aliases = aliasRules?.length && resolveAlias
    const modules = [p,...p.dependencies].map(module=>{
      const files = aliases ? sources(module,{allowEmpty:true}).kotlin : []
      return [module,kotlinInputs(module,files,bindingPlugins(module))]
    })
    if (!aliases) return
    const entries = new Map()
    for (const [module,inputs] of modules) for (const file of inputs) {
      const content=kotlinText(module,file)
      if (!content.includes("\`")) continue
      for (const site of kotlinImports(content,file)) {
        if (site.parts[0]!=="file") continue
        const id=site.parts[1]
        if (!aliasRules.some(({find})=>typeof find==="string" ? id===find || id.startsWith(find+"/") :
          new RegExp(find.source,find.flags).test(id))) continue
        const resolved=await resolveAlias(id,module.virtualSources.get(file)?.host ?? file)
        const target=resolved?.id?.split("?")[0]
        if (!target || resolved.external || !statSync(target,{throwIfNoEntry:false})?.isFile())
          throw importError(site,"Vite alias '"+id+"' must resolve to a local source file")
        const path=realpathSync(target)
        if (entries.has(id) && entries.get(id)!==path)
          throw importError(site,"Vite resolved '"+id+"' to both "+entries.get(id)+" and "+path)
        entries.set(id,path)
      }
    }
    return Object.fromEntries(entries)
  }
  const issues = diagnostics()
  const ready = new Set(), lastStats = new Map()
  const sessions = new Map(), builds = new Map()
  const typeInputs = new Map(), failedInputs = new Map()
  let watcher, configurationError
  // Vite ignores node_modules by default. Observe just the manifests and
  // declarations actually used by this graph, never the entire package tree.
  const polled=new Map()
  function observe(paths) {
    if (!watcher) return
    for (const path of paths) {
      const file=normalizePath(path)
      if (graph.some(p=>isGenerated(p,file))) continue
      if (!file.includes("/node_modules/")) {
        watcher.add(file)
        continue
      }
      if (polled.has(file) || file.includes("/node_modules/@evil-kt/stdlib/")) continue
      const listener=(next,old)=>{
        if (next.ctimeMs!==old.ctimeMs || next.ino!==old.ino)
          watcher?.emit(!next.ino?"unlink":!old.ino?"add":"change",file)
      }
      polled.set(file,listener)
      watchFile(file,{interval:450,persistent:false},listener)
    }
  }
  const localModules = new Map()
  const scriptSources = new Map()
  const files = new Map(), factories = new Map(), perFile = new Map()
  const adapters = new Map(), registrations = new Map()
  let tail = Promise.resolve()
  function rebuild(p, force, timestamp, recheck = false) {
    const next = tail.then(async () => {
      if (!["library", "application"].includes(p.kind)) throw new Error("No JS output in " + p.name)
      let result
      const aliases = await resolveImports(p)
      if (!p.hmr || options.incremental === false) result = await compile(p.root, { force, dev: p.hmr, env: p.name, aliases, watchInputs: dev, standalone:false, checkOnly:true })
      else {
        if (!sessions.has(p.name)) sessions.set(p.name, developmentSession(p.root, p.name))
        result = await sessions.get(p.name).build({ force, timestamp, aliases, recheck, startupCache: options.startupCache === true })
      }
      if (p.perFile && (!adapters.has(p) || result.graph || result.layout || (result.changed && !result.update))) {
        const manifest = JSON.parse(readFileSync(join(p.output,"kt-modules.json"),"utf8"))
        const entries = new Map(Object.entries(manifest).map(([file,path])=>[file,normalizePath(join(p.output,path))]))
        adapters.set(p,entries)
        for (const [id,name] of registrations) if (name === p.name) registrations.delete(id)
        if ((result.graph ?? perFile.get(p.name))?.registry) for (const id of entries.values()) registrations.set(id,p.name)
      }
      if (result.graph) {
        perFile.set(p.name,result.graph)
        for (const [id,target] of files) if (target.project === p) files.delete(id)
        for (const [id,target] of factories) if (target.project === p) factories.delete(id)
        for (const [name,{path,factory}] of Object.entries(result.graph.components)) {
          const id = normalizePath(path)
          if (!files.has(id)) files.set(id,{project:p,scope:result.graph.scope,names:[]})
          files.get(id).names.push(name)
          factories.set(normalizePath(factory),{project:p,implementation:id,name})
        }
      }
      if (result.localModules) localModules.set(p,result.localModules)
      failedInputs.delete(p)
      if (result.typeInputs) {
        const inputs = result.typeInputs.map(normalizePath)
        typeInputs.set(p,new Set([...typeInputs.get(p) ?? [], ...inputs]))
        observe(inputs)
      }
      ready.add(p)
      if (result.stats) lastStats.set(p,result.stats)
      issues.recovered(p)
      return result
    })
    const last = builds.get(p)
    builds.set(p, next)
    next.catch(error => {
      if (dev && error.typeInputs?.length) {
        const files = error.typeInputs.map(normalizePath)
        failedInputs.set(p,new Set(files))
        observe(files)
      }
      if (dev) issues.report(p,error)
      if (builds.get(p) === next) {
        if (last) builds.set(p,last)
        // Retain the environment in the watch set even on the first failure.
        else if (!dev) builds.delete(p)
      }
    })
    tail = next.catch(() => {})
    return next
  }
  let refreshing
  async function reset(retired = graph) {
    await tail
    for (const [file,listener] of polled) unwatchFile(file,listener)
    polled.clear()
    configurationError=undefined
    const names = new Set(retired.map(p=>p.name))
    for (const [id,name] of registrations) if (names.has(name)) registrations.delete(id)
    for (const map of [files,factories]) for (const [id,target] of map)
      if (names.has(target.project.name)) map.delete(id)
    await Promise.all(retired.map(async p=>{
      for (const map of [builds,adapters,localModules,typeInputs,failedInputs,ready,lastStats]) map.delete(p)
      perFile.delete(p.name)
      const session = sessions.get(p.name)
      sessions.delete(p.name)
      if (session) await session.close()
    }))
  }
  async function refresh(server,file) {
    // Keep Vite and its socket alive while replacing the Kotlin graph. A
    // malformed edit must not destroy the server needed for recovery.
    let next, selected
    try {
      next=environmentsAt(main.root,{dev:true})
      selected=selectProject(next,options.env)
    } catch(error) {
      // An invalid edit must not replace a still-active source error.
      configurationError ??= {...main}
      issues.report(configurationError,error)
      return
    }
    const dirty=affectedEnvironments(graph,next,file)
    const active=new Set([...builds.keys()].map(p=>p.name))
    const previous=new Map(graph.map(p=>[p.name,p]))
    const retired=graph.filter(p=>dirty.has(p.name))
    const recover=configurationError
    const switchMain=main.name!==selected.name
    await reset(retired)
    for (const p of retired) issues.recovered(p)
    if (recover) issues.recovered(recover)
    const retained=new Map()
    graph=next.map(p=>{
      // Keep object identity for maps keyed by project, including its
      // previous successful build and any outstanding source diagnostics.
      const current=dirty.has(p.name) ? p : previous.get(p.name)
      current.configInputs=p.configInputs
      current.watches=p.watches
      current.tsModules=p.tsModules
      current.dependencies=p.dependencies.map(dep=>retained.get(dep.name))
      retained.set(p.name,current)
      return current
    })
    main=retained.get(selected.name)
    observe(graph.flatMap(p=>[...p.roots,...p.watches]))
    for (const set of [...typeInputs.values(),...failedInputs.values()]) observe(set)
    const targets=graph.filter(p=>(dirty.has(p.name) && active.has(p.name)) || (p===main && switchMain))
    if (!targets.length && !retired.some(p=>active.has(p.name)) && !recover && next.length===previous.size) return
    let failed=false
    for (const p of targets) {
      try { await rebuild(p,false) } catch { failed=true }
    }
    if (failed) return
    server.moduleGraph.invalidateAll()
    server.ws.send({type:"full-reload"})
  }
  const relevant = (p, file, virtual) => [p, ...p.dependencies].some(item =>
    file.endsWith(".kt") ? matches(item, file) : item.api === file ||
      virtual.has(item) ||
      typeInputs.get(item)?.has(file) || failedInputs.get(item)?.has(file) ||
      Object.values(localModules.get(item) ?? {}).includes(file) ||
      (issues.failed(p) && item.roots.some(root=>file.startsWith(normalizePath(root)+"/"))) ||
      sources(item, { allowEmpty: true }).scripts.includes(file))
  return {
    name: "kjs:kotlin-js",
    enforce: "pre",
    api: {
      async lastBuildStats(env) {
        const project = env ? selectProject(graph,env) : main
        await builds.get(project)
        return structuredClone(lastStats.get(project))
      }
    },
    config: () => ({
      server: { watch: { ignored: ["**/.kjs/**", "**/.kjs-idea/**"] } },
      optimizeDeps: { exclude: ["@evil-kt/stdlib", "@evil-kt/kjs/stdlib", "virtual:kotlin", "virtual:kjs-api", "virtual:kjs-linked", "virtual:kjs-hmr",
        "virtual:kjs-file-hmr", "virtual:kjs-register", "virtual:kjs-components"] },
    }),
    configResolved(config) {
      dev = config.command === "serve" && !config.isPreview
      aliasRules = (config.resolve?.alias ?? []).filter(a=>a.find && !String(a.find).includes("@vite"))
      if (options.configController?.restarting) return
      graph = environmentsAt(config.root, { dev })
      main = selectProject(graph, options.env)
    },
    async buildStart() {
      resolveAlias = (id, importer) => this.resolve(id,importer,{skipSelf:true})
      for (const p of graph) for (const path of [...p.roots, ...p.watches]) this.addWatchFile(path)
      try { await rebuild(main, options.force) }
      catch (error) { if (!dev) throw error }
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        if (!dev) return
        // Never evaluate the application's imports against an absent graph.
        // This shell still goes through Vite's normal client injection.
        if (!ready.has(main) && issues.failed(main)) html =
          '<!doctype html><html><head><meta charset="utf-8"><title>kjs</title></head><body data-kjs-waiting></body></html>'
        return {html,tags:[{tag:"script",attrs:{type:"module"},children:'import "virtual:kjs-diagnostics"',injectTo:"head-prepend"}]}
      },
    },
    async closeBundle() {
      // Vite creates the replacement server before closing its predecessor.
      // Keep this plugin's app session across a Kotlin config-only reload.
      if (options.configController?.restarting) return
      await refreshing
      await reset()
      watcher=undefined
      scriptSources.clear()
      issues.clear()
    },
    async resolveId(id, importer) {
      if (dev && id === "virtual:kjs-diagnostics") return "\0"+id
      const virtual = id.startsWith(virtualPrefix)
      if (virtual || id.endsWith(".kt") && !id.startsWith("\0")) {
        const resolved = virtual ? undefined : await this.resolve(id,importer,{skipSelf:true})
        if (!virtual && (!resolved || resolved.external)) return
        const sourceOf = p=>virtual ? virtualPath(p,id.slice(virtualPrefix.length)) :
          matches(p,resolved.id) ? resolved.id : undefined
        const owners = graph.filter(p=>["application","library"].includes(p.kind) && sourceOf(p))
        if (virtual && !owners.length && issues.failed(main)) return "\0virtual:kjs-pending"
        if (!owners.length) throw Error("Kotlin file is outside the configured source sets: "+(resolved?.id ?? id))
        const p = owners.length === 1 ? owners[0] : options.env && owners.find(p=>p.name===options.env)
        if (!p) throw Error("Ambiguous Kotlin import "+id+" in "+owners.map(p=>p.name).join(", ")+". Select an env in kotlinJs({ env }).")
        if (!p.perFile) throw Error("Direct .kt imports require per-file ESM output in "+p.name)
        if (issues.failed(p) && !ready.has(p)) return "\0virtual:kjs-pending"
        const source = sourceOf(p)
        await (builds.get(p) ?? rebuild(p,options.force))
        const entry = adapters.get(p).get(normalizePath(relative(p.root,source)))
        if (!entry) throw Error("No public Kotlin/JS module for "+id+". Check public visibility, @JsIgnore and the kjs compiler plugin.")
        return entry
      }
      if (id.startsWith("virtual:kjs-register/")) return "\0"+id
      if (id.startsWith("virtual:kjs-components/")) {
        const registry = perFile.get(id.split("/")[1])?.registry
        if (registry) return normalizePath(registry)
        throw Error("Missing Kotlin component registry for "+id)
      }
      if (id === "virtual:kjs-file-hmr") return "\0virtual:kjs-file-hmr"
      if (id === "virtual:kjs-hmr") return "\0virtual:kjs-hmr"
      if (id.startsWith("virtual:kjs-api/") && id.split("/").length === 3) {
        const p = selectProject(graph,id.split("/")[1])
        await (builds.get(p) ?? rebuild(p,options.force))
        const path = localModules.get(p)?.[id]
        if (!path) throw Error("Unknown Kotlin JS binding "+id)
        return normalizePath(path)
      }
      const match = /^virtual:(kotlin|kjs-linked|kjs-api)(?:\/([\w-]+))?$/.exec(id)
      if (!match) return
      const p = match[2] ? selectProject(graph, match[2]) : main
      if (match[1] === "kjs-api") return p.api && normalizePath(p.api)
      if (issues.failed(p) && !ready.has(p)) return "\0virtual:kjs-pending"
      await (builds.get(p) ?? rebuild(p, options.force))
      return match[1] === "kotlin" && p.hmr ? "\0virtual:kotlin/" + p.name : normalizePath(p.js)
    },
    load(id) {
      if (id === "\0virtual:kjs-diagnostics") return readFileSync(new URL("./diagnostics-client.mjs",import.meta.url),"utf8")
      if (id === "\0virtual:kjs-pending") return "export {}"
      if (id.startsWith("\0virtual:kjs-register/")) {
        const name = id.split("/")[1]
        return registration(name,perFile.get(name))
      }
      if (id === "\0virtual:kjs-file-hmr") return readFileSync(new URL("./file-hmr-client.mjs",import.meta.url),"utf8")
      if (id === "\0virtual:kjs-hmr") return readFileSync(new URL("./hmr-client.mjs", import.meta.url), "utf8")
      if (id.startsWith("\0virtual:kotlin/")) {
        const name = id.split("/")[1]
        return wrapper(name,perFile.get(name))
      }
    },
    transform(code,id) {
      if (dev && options.memberHmr!==false && this.environment?.name==="client" &&
          /\.m?[jt]s$/.test(id) && !id.includes("/node_modules/") &&
          graph.some(p=>p.perFile && p.roots.some(dir=>id.startsWith(normalizePath(dir)+"/"))))
        scriptSources.set(id,code)
      const registration = registrations.get(id)
      if (registration) {
        const implementation=id.replace(/\.export\.mjs$/,".mjs")
        const component=files.get(implementation)
        if (component) code=componentExports(code,id,implementation,component.names)
        return {code:`import "virtual:kjs-register/${registration}"\n`+code,map:null}
      }
      const factory = factories.get(id)
      if (factory) return {code:factoryModule(code,id,factory),map:null}
      const target = files.get(id)
      if (!target) return
      const js = componentModule(code,id,target)
      if (js) return {code:js,map:null}
    },
    configureServer(server) {
      watcher=server.watcher
      issues.connect(server)
      server.middlewares.use(editorMiddleware(server,issues.locations))
      server.ws.on("kjs:applied", ({ timestamp, mode } = {}) => {
        if (Number.isSafeInteger(timestamp) && ["text", "incremental", "cold", "typescript"].includes(mode)) {
          console.log("[kjs] " + mode + " Vite → Vue DOM → ack " + (Date.now() - timestamp) + " ms")
        }
      })
      observe(graph.flatMap(p => [...p.roots, ...p.watches]))
    },
    // Host transforms may filter their own modules. Append Kotlin changes
    // after those filters so one edit updates both sides of the same graph.
    hotUpdate: {order:"post", async handler({ type, file, server, modules, timestamp }) {
      if (this.environment.name !== "client") return
      if (type==="delete") scriptSources.delete(file)
      const moduleGraph = this.environment.moduleGraph
      if (options.configController?.owns(file)) return []
      while (refreshing) await refreshing
      if (graph.some(p=>isGenerated(p,file))) return
      if (graph.some(p => p.watches.includes(file) ||
          file.endsWith(".klib") && p.config.localKlibs?.some(input=>input===dirname(file))) || configurationError && file.endsWith(".json")) {
        refreshing=refresh(server,file)
        try { await refreshing } finally { refreshing=undefined }
        return []
      }
      const virtual = new Set(graph.filter(p=>virtualChange(p,file)))
      if (!/\.(kt|m?[jt]sx?)$/.test(file) && !virtual.size) {
        // During the first failed compile there is no published module map.
        // Let a corrected plugin source inside the environment retry it.
        const known = [...typeInputs.values(),...failedInputs.values()].some(set=>set.has(file)) ||
          [...localModules.values()].some(map=>Object.values(map).includes(file))
        if (!known && ![...builds.keys()].some(p=>issues.failed(p) && p.tools.packages.some(pkg=>pkg.plugins?.length) &&
            p.roots.some(root=>file.startsWith(normalizePath(root)+"/")))) return
      }
      // An editor move reports a create and an unlink. Observe the final
      // source manifest once even if the two notifications arrive apart.
      if (file.endsWith(".kt") && type !== "update") await new Promise(resolve=>setTimeout(resolve,24))
      const updated = new Set(modules)
      for (const p of builds.keys()) {
        if (!relevant(p, file, virtual)) continue
        const first = !ready.has(p)
        let result
        try { result = await rebuild(p, false, timestamp, !file.endsWith(".kt") && typeInputs.get(p)?.has(file)) }
        catch { return [] } // keep the previous graph and the running application
        const { changed, changedModules = [], removedModules = [], update, graph:reset } = result
        if (first) {
          server.moduleGraph.invalidateAll()
          server.ws.send({type:"full-reload"})
          return []
        }
        if (p.hmr && !p.perFile && !file.endsWith(".kt") &&
            [p.api,...Object.values(localModules.get(p) ?? {})].some(api=>api && (file === api || reachesApi(modules, api)))) {
          server.moduleGraph.invalidateAll()
          server.ws.send({ type: "full-reload" })
          return []
        }
        if (result.relocated && Object.keys(result.relocated).length) {
          const current=perFile.get(p.name)
          if (current?.registry) {
            for (const [name,file] of Object.entries(result.relocated)) current.components[name].file=file
            const registration=moduleGraph.getModuleById("\0virtual:kjs-register/"+p.name)
            if (registration) moduleGraph.invalidateModule(registration)
            server.ws.send({type:"custom",event:"kjs:relocated",data:{scope:current.scope,files:result.relocated}})
          }
        }
        if (!changed) {
          if (p.perFile && p.hmr && builds.size===1 && type==="update" && modules.length===1 &&
              scriptSources.has(file) && modules[0].id===file && options.memberHmr!==false) {
            const roots=scriptRoots(moduleGraph,modules[0],scriptSources,
              p,localModules.get(p),timestamp)
            if (roots) return roots
          }
          continue
        }
        if (!p.perFile && type !== "update" && file.endsWith(".kt")) {
          moduleGraph.invalidateAll()
          server.ws.send({type:"full-reload"})
          return []
        }
        if (p.perFile) {
          if (reset || !update) {
            server.moduleGraph.invalidateAll()
            server.ws.send({type:"full-reload"})
            return []
          }
          for (const path of removedModules) {
            const id = normalizePath(path)
            for (const mod of moduleGraph.getModulesByFile(id) ?? [])
              moduleGraph.invalidateModule(mod,new Set(),timestamp,true)
            moduleGraph.onFileDelete(id)
          }
          const impact = result.stats?.member
          const selective = options.memberHmr !== false && !result.layout && impact &&
            changedModules.includes(impact.provider) && memberRoots(moduleGraph,impact,timestamp)
          if (selective) {
            for (const mod of selective.affected) updated.add(mod)
            impact.roots = selective.affected.map(mod=>mod.id)
            impact.skipped = selective.skipped
            const names=paths=>paths.map(path=>basename(path)).join(", ")
            server.config.logger.info("[kjs] HMR "+impact.changed.map(name=>impact.owner+"."+name).join(", ")+
              " → "+(names(impact.roots)||"no active callers")+" (skipped "+names(impact.skipped)+")")
          }
          // Invalidate the entire group in the same Vite update. The graph
          // deduplicates boundaries reached through more than one importer.
          for (const path of changedModules) {
            if (selective && path === impact.provider) continue
            const id = normalizePath(path)
            const target = files.get(id)
            if (target) {
              const own = target.names.filter(n=>update.changed.includes(n))
              target.update = {...update,changed:own.length ? own : target.names}
            }
            for (const mod of moduleGraph.getModulesByFile(id) ?? []) {
              if (result.layout && !mod.importers.size && !mod.isSelfAccepting)
                moduleGraph.invalidateModule(mod,new Set(),timestamp,true)
              else updated.add(mod)
            }
          }
          continue
        }
        const kotlin = moduleGraph.getModuleById(normalizePath(p.js))
        if (!kotlin) {
          server.ws.send({ type: "full-reload" })
          return []
        }
        updated.add(kotlin)
        for (const path of changedModules) {
          const module = moduleGraph.getModuleById(normalizePath(path))
          if (module) updated.add(module)
        }
      }
      return [...updated]
    }},
  }
}
