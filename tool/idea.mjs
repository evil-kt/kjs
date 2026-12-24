// Invoked by the IDE only after project trust. The plugin owns stdin for
// this process and never needs a global TS socket or a running Vite server.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, join, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import { provision } from "../lib/toolchain.js"
import { projectApi } from "./api.mjs"
import { importCatalog } from "./imports.mjs"
import { prepareInputs, publish, compileEnvironment } from "./compile.mjs"
import { compileWithInference } from "./compiler.mjs"
import { environmentsAt, selectProject, importSources } from "./project.mjs"
import { globSync } from "tinyglobby"
import { startInference } from "./service.mjs"
import { startNavigation } from "./idea-navigation.mjs"

// IDEA owns each source tree once. When environments overlap, make the user's
// selection the owner. The CLI still builds every requested variant.
export async function openIdeaProject(root, send, additions) {
  const graph = environmentsAt(root)
  root = graph[0].root
  const selected = selectProject(graph, graph.find(p => p.name === process.env.KJS_IDEA_ENV)?.name)
  const active = []
  for (const p of [selected, ...graph.filter(p => p !== selected)]) {
    if (!active.some(other => p.roots.some(a => other.roots.some(b =>
      a === b || a.startsWith(b + sep) || b.startsWith(a + sep))))) active.push(p)
  }
  // Keep module identities stable when a selection only changes an overlapping variant.
  active.sort((a, b) => graph.indexOf(a) - graph.indexOf(b))
  const primary = selectProject(active)
  active.unshift(...active.splice(active.indexOf(primary), 1))
  const output = join(root, ".kjs-idea")
  const marker = ".generated-by-kjs"
  const generation = randomUUID()
  const services = [], models = [], declarations = []
  const cache = join(root, ".kjs")
  mkdirSync(cache, { recursive: true })
  const work = mkdtempSync(join(cache, "idea-"))
  const close = async () => { await Promise.all(services.map(s => s.close())) }
  try {
    if (existsSync(output) && !existsSync(join(output, marker))) throw new Error("Refusing to replace an unmanaged folder: " + output)
    const next = join(work, "model")
    mkdirSync(next)
    writeFileSync(join(next, marker), generation)
    const required = new Set(active.flatMap(p => p.dependencies))
    for (const dep of graph) if (required.has(dep)) await compileEnvironment({ ...dep, outputDir: undefined })
    for (const p of active) {
      const { kotlin, scripts } = importSources(p, { allowEmpty: true, idea:true, additions })
      const api = projectApi(p, undefined, {idea:true})
      const tools = await provision(p.tools)
      const scratch = join(work, p.name + "-build")
      mkdirSync(scratch)
      const components = prepareInputs(p, api, tools, scratch, false, kotlin)
      api.context.catalog = importCatalog(p,scripts,api.completions)
      const sub = p.multi ? p.name : ""
      const generated = join(next, sub, "kotlin")
      mkdirSync(generated, { recursive: true })
      cpSync(join(scratch, "bindings"), join(generated, "bindings"), { recursive: true })
      if (components.length) cpSync(join(scratch, "generated"), join(generated, "components"), { recursive: true })
      const types = join(sub, basename(p.types))
      if (existsSync(join(output, types))) cpSync(join(output, types), join(next, types))
      const service = tools.projection && !api.empty ? await startInference(api.header, api.base, api.context) : null
      if (service) services.push(service)
      const modules = p.dependencies.filter(dep => active.includes(dep))
      const included = new Set(kotlin)
      const excluded = [...new Set(p.roots.flatMap(cwd => globSync("**/*.kt", {
        cwd, absolute: true, ignore: ["**/node_modules/**", "**/.kjs/**", "**/.kjs-idea/**", "**/dist/**"],
        followSymbolicLinks: false
      })))].filter(file => !included.has(file) && !active.some(other =>
        other !== p && other.roots.some(source => file.startsWith(source + sep))))
      models.push({ module: p.name, socket: service?.endpoint, source: p.src, roots: p.roots, files: kotlin, scripts,
        excluded,
        generated: join(output, sub, "kotlin"), libraries: tools.classpath.filter(lib => !modules.some(dep => dep.klib === lib)),
        options: tools.compilerOptions, typescript: { fallback: p.fallback }, modules: modules.map(dep => dep.name),
        packages: p.tools.packages.map(pkg => pkg.manifest), hmr: tools.hmr,
        watch: [...new Set([...p.watches, ...api.inputs])], dependsOn: p.dependsOn, friends: p.friends,
        processors: tools.processors, compilerPlugins: tools.plugins,
        bindings: api.files.map(f => basename(f)), components: components.length })
      if (["library", "application"].includes(p.kind) && tools.compilerOptions.generateDts &&
          scripts.some(f => /virtual:kotlin|\.kt["']/.test(readFileSync(f, "utf8")))) {
        declarations.push(async () => {
          const out = join(scratch, "types")
          await compileWithInference(api, [...kotlin, ...components], p.module, scratch, out, { ...tools, tools, kind: p.kind })
          const path = join(output, types)
          if (readFileSync(join(output, marker), "utf8") === generation) {
            if (p.perFile) {
              for (const child of globSync(["**/*.d.mts","kt/**/*.d.kt.ts"],{cwd:out})) {
                if (child !== basename(p.types)) cpSync(join(out,child),join(output,sub,child))
              }
            }
            renameSync(join(out, basename(p.types)), path)
            send({ event: "types", module: p.name, path })
          }
        })
      }
    }
    if (process.env.KJS_IDEA_NAVIGATION === "1") {
      services.push(await startNavigation(next,new Set(models.flatMap(m=>m.files)),send))
    }
    publish(next, output, work)
    send({ event: "model", projection: "ts-view-1", ...models[0], models, selected: selected.name, environments: graph.map(p => p.name) })
    for (const emit of declarations) {
      try { await emit() } catch (error) { send({ event: "diagnostic", message: error.message }) }
    }
    return { close }
  } catch (error) {
    await close()
    throw error
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const send = data => console.log("KJS_IDEA " + JSON.stringify(data))
  const closed = new Promise(resolve => {
    process.stdin.once("end", resolve)
    process.stdin.once("error", resolve)
    process.once("SIGTERM", resolve)
    process.once("SIGINT", resolve)
    process.stdin.resume()
  })
  try {
    let additions
    if (process.env.KJS_IDEA_IMPORTS === "1") {
      const lines = createInterface({input:process.stdin})
      for await (const line of lines) {
        additions = new Map(Object.entries(JSON.parse(line)))
        break
      }
      process.stdin.resume()
    }
    const service = await openIdeaProject(process.cwd(), send, additions)
    await closed
    await service.close()
  } catch (e) {
    send({ event: "error", message: e.message })
    process.exitCode = 1
  } finally {
    process.stdin.pause()
  }
}
