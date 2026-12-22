import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, delimiter, join } from "node:path"
import { createInterface } from "node:readline"
import ts from "typescript"
import { compilerClasspath, compilerFlags, hmrProperties } from "../lib/kotlin.js"
import { provision } from "../lib/toolchain.js"
import { projectApi } from "./api.mjs"
import { checkTS, compileEnvironment, dependencyProject, fingerprint, prepareInputs, publish } from "./compile.mjs"
import { pluginDir } from "./compiler.mjs"
import { publicModule } from "./declarations.mjs"
import { componentBridge, componentRevision } from "./hmr.mjs"
import { ranges, updateText } from "./literals.mjs"
import { projectAt, sources } from "./project.mjs"
import { startInference } from "./service.mjs"

const read = file => readFileSync(file, "utf8")
const decode = data => Buffer.from(data, "base64").toString()
const snapshot = kotlin => new Map(kotlin.map(f => [f, read(f).replace(/\r\n?/g, "\n")]))
const ms = start => Math.round(performance.now() - start)
function scriptKey(files) {
  const hash = createHash("sha256")
  for (const f of files) hash.update(f).update("\0").update(readFileSync(f)).update("\0")
  return hash.digest("hex")
}

// No listening JVM server. The sole client is this worker, over private pipes.
function daemon(s, files, runner, plugin) {
  const { p, tools, work, service } = s
  const flags = compilerFlags(tools)
  const child = spawn(tools.java, ["--enable-native-access=ALL-UNNAMED", "-Xmx2g", "-XX:+DisableExplicitGC",
    "-XX:ActiveProcessorCount=4", "-Dkjs.componentIndex=" + join(work, "classes.tsv"),
    ...hmrProperties(tools.hmr),
    "-Dkjs.textSlots=" + join(work, "slots.tsv"), "-cp", [...compilerClasspath(tools, plugin), runner].join(delimiter),
    "dev.kjs.dev.IncrementalKt", work, p.module, tools.classpath.join(delimiter),
    [plugin, ...tools.plugins].join(delimiter),
    ...[flags.common, flags.frontend, flags.link].flatMap(a => [String(a.length), ...a]), ...files],
  { env: { ...process.env, KJS_SOCKET: service.endpoint, KJS_PUBLIC_INDEX: join(work,"exports.json") }, stdio: "pipe" })
  let stderr = ""
  child.stderr.on("data", buf => { stderr = (stderr + buf).slice(-16384) })
  child.on("error", err => { stderr += err.message })
  child.stdin.on("error", err => { stderr += err.message })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  return {
    async run() {
      child.stdin.write("build\n")
      for (;;) {
        const result = await lines.next()
        if (result.done) throw new Error("Kotlin compiler process exited\n" + stderr)
        if (!result.value.startsWith("KJS\t")) continue
        const [, status, front, link, incremental, dirty, log, backend, modules, symbols, stages, reason,
          fir, sources, libraries, phases] = result.value.split("\t")
        if (status === "reset") return null
        if (status === "error") {
          const error = decode(front)
          const failure = new Error(error)
          failure.diagnostic = /\.kt:\d+:\d+: error:/.test(error) && !error.includes("exception:")
          throw failure
        }
        if (status !== "ok") throw new Error("Invalid compiler response")
        if (log) console.warn(decode(log))
        return { mode: incremental === "true" ? "incremental" : "cold", front: +front, link: +link,
          fir, sources: +sources, libraries: +libraries, phases: phases ? phases.split(",").map(Number) : [],
          backend, modules: +modules, symbols: +symbols, stages: stages ? stages.split(",").map(Number) : [],
          reason: reason ? decode(reason) : "",
          files: dirty ? decode(dirty).split("\0") : [] }
      }
    },
    async close() {
      if (child.exitCode != null || child.signalCode != null) return
      const closed = once(child, "close").catch(() => {})
      child.stdin.end()
      const timeout = setTimeout(() => child.kill(), 3000)
      try { await closed } finally { clearTimeout(timeout) }
    },
  }
}

async function initialize(s, reuse) {
  const { p, api, kotlin, work } = s
  const tools = s.tools = await provision(p.tools)
  const runner = await pluginDir(tools, true)
  const plugin = await pluginDir(tools)
  const generated = prepareInputs(p, api, tools, work, reuse, kotlin)
  s.bridge = componentBridge(generated, work, tools.hmr, true)
  const files = [...api.files, ...kotlin, ...generated]
  if (s.bridge.source) files.push(s.bridge.source)
  s.service = await startInference(api.header, api.base, api.context)
  s.compiler = daemon(s, files, runner, plugin)
  console.log(`[kjs] ${kotlin.length} Kotlin, ${generated.length} KSP${reuse ? " (reused)" : ""}, incremental JVM ready`)
}

function mergeIndex(s, stats, input) {
  const classes = ranges(read(join(s.work, "classes.tsv")))
  const slots = ranges(read(join(s.work, "slots.tsv")))
  const previous = s.compiled
  if (previous) {
    for (const file of s.kotlin) {
      if (classes.has(file)) continue
      if (previous.sources.get(file) !== input.get(file) && previous.classes.has(file)) {
        throw new Error("Incomplete component index for " + file)
      }
      classes.set(file, previous.classes.get(file) ?? [])
      slots.set(file, previous.slots.get(file) ?? [])
    }
  }
  if (stats.mode === "incremental") stats.files = stats.files.map(file => basename(file))
  return { sources: input, classes, slots }
}

// With DCE off the JS linker emits declarations for dependencies as well.
// Suppress unused stdlib helpers which the application's ESM does not export.
export function developmentTypes(raw, linked) {
  const types = raw.replace(/^export declare function __kjs(?:Components|SetText)\(.*\): .*\n?/gm, "")
  const helpers = /^(?:Kt(?:Mutable)?(?:Set|List|Map)|Pair)$/
  const file = ts.createSourceFile("module.d.mts", types, ts.ScriptTarget.Latest)
  const [application, stdlib] = [[], []]
  for (const stmt of file.statements) {
    const name = stmt.name?.text
    const section = name && helpers.test(name) ? stdlib : application
    section.push(stmt.getFullText(file))
  }
  if (!stdlib.length) return types
  const remaining = application.join("")
  const start = linked.lastIndexOf("//region block: exports")
  if (start === -1) return types
  const exports = linked.slice(start)
  if (/\b(?:Kt(?:Mutable)?(?:Set|List|Map)|Pair)\b/.test(remaining + exports)) return types
  return remaining + types.slice(file.statements.end)
}

function commit(s, key, revision, stats, timestamp) {
  const { p, work } = s
  const js = basename(p.js)
  const out = join(work, "out")
  const appended = "\nexport const __kjsRevision = " + JSON.stringify(revision && {
    ...revision, timestamp, mode: stats.mode,
  }) + ";\n"
  const changedModules = []
  if (stats.mode === "text") {
    const temp = join(work, "pending.mjs")
    writeFileSync(temp, s.linked + appended)
    renameSync(temp, p.js)
    writeFileSync(join(p.output, "key"), key)
  } else {
    const next = mkdtempSync(join(work, "publish-"))
    const previous = mkdtempSync(join(work, "rollback-"))
    try {
      for (const file of readdirSync(out)) {
        if (file.endsWith(".map")) {
          cpSync(join(out, file), join(next, file))
          continue
        }
        if (!file.endsWith(".mjs") || file === js) continue
        const contents = readFileSync(join(out, file))
        const existing = join(p.output, file)
        if (!existsSync(existing) || !contents.equals(readFileSync(existing))) changedModules.push(existing)
        writeFileSync(join(next, file), contents)
      }
      const types = join(next, basename(p.types))
      const rawTypes = read(join(out, basename(p.types)))
      const raw = read(join(out, js))
      if (!s.exports && existsSync(join(work,"exports.json"))) {
        const index = JSON.parse(read(join(work,"exports.json")))
        s.exports = { ...index, types: index.types.map(tree => ({ tree })) }
      }
      const base = rawTypes === s.rawTypes ? s.baseTypes : developmentTypes(rawTypes, raw)
      const { js: linked, types: declaration } = publicModule(raw, base, s.exports, s.api.context.libraries)
      writeFileSync(join(next, js), linked + appended)
      writeFileSync(types, declaration)
      if (s.declaration !== declaration) checkTS(p, s.scripts, types, s.api)
      for (const dir of ["bindings", "generated"]) cpSync(join(work, dir), join(next, dir), { recursive: true })
      writeFileSync(join(next, "key"), key)
      publish(next, p.output, previous)
      s.linked = linked
      s.rawTypes = rawTypes
      s.baseTypes = base
      s.declaration = declaration
    } finally {
      rmSync(previous, { recursive: true, force: true })
      rmSync(next, { recursive: true, force: true })
    }
  }
  s.key = key
  return { changed: true, js: p.js, types: p.types, changedModules, stats }
}

export function developmentCompiler(root, env) {
  let state
  async function close() {
    const s = state
    state = null
    if (!s) return
    await s.compiler?.close()
    await s.service?.close()
    rmSync(s.work, { recursive: true, force: true })
  }

  async function build({ force = false, timestamp } = {}) {
    const start = performance.now()
    const p = projectAt(root, { dev: true, env })
    for (const dep of p.dependencies) await compileEnvironment(dependencyProject(dep))
    if (!p.hmr) return compileEnvironment(p, force)
    const { kotlin, scripts } = sources(p)
    const scriptsHash = scriptKey(scripts)
    let s = state
    const api = s && s.scriptsHash === scriptsHash && s.p.api === p.api && !force ? s.api :
      projectApi(p)
    const { key, shared } = fingerprint(p, kotlin, api)
    const input = snapshot(kotlin)
    if (s && (force || shared !== s.shared || JSON.stringify(kotlin) !== JSON.stringify(s.kotlin))) {
      await close()
      if (api === s.api && shared !== s.shared) return build({ force, timestamp })
      s = null
    }
    if (s && s.scriptsHash !== scriptsHash) {
      checkTS(p, scripts, p.types, api)
      Object.assign(s, { scripts, scriptsHash, api })
    }
    if (s?.key === key) return { changed: false, js: p.js, types: p.types }
    try {
      if (!s) {
        mkdirSync(p.cache, { recursive: true })
        s = state = { p, kotlin, scripts, scriptsHash, shared, api, work: mkdtempSync(join(p.cache, "ic-")) }
        const stamp = join(p.output, "key")
        const reuse = !force && existsSync(stamp) && read(stamp) === key && existsSync(join(p.output, "generated"))
        await initialize(s, reuse)
      }
      let patch = s.canPatch && updateText(s.compiled, input)
      let stats = { mode: "text", files: [], front: 0, link: 0 }
      if (!patch) {
        stats = await s.compiler.run()
        if (!stats) {
          if (!s.compiled) throw new Error("Incremental compiler could not initialize")
          await close()
          return build({ force: true, timestamp })
        }
        s.compiled = mergeIndex(s, stats, input)
        patch = updateText(s.compiled, input)
      }
      const revision = componentRevision(p, s.bridge.entries, kotlin, patch.index, shared)
      s.canPatch = !!revision
      if (revision && Object.keys(patch.values).length) revision.text = patch.values
      const latest = sources(p)
      if (fingerprint(p, latest.kotlin, api).key !== key || scriptKey(latest.scripts) !== scriptsHash) {
        throw new Error("Sources changed during compilation")
      }
      const result = commit(s, key, revision, stats, timestamp)
      stats.total = ms(start)
      if (stats.fir && stats.fir !== "standard") {
        const reused = stats.sources - stats.files.length
        const times = stats.phases.length ? `, view/resolve/convert/serialize ${stats.phases.join("/")} ms` : ""
        console.log(`[kjs] FIR ${stats.fir} (${reused}/${stats.sources} files reused, ${stats.libraries} library sessions${times})`)
      }
      if (stats.backend) {
        const details = stats.backend === "resident" ? `read/lower/emit ${stats.stages.join("/")} ms` :
          `${stats.modules} modules, ${stats.symbols} symbols${stats.reason ? ", " + stats.reason : ""}`
        console.log(`[kjs] IR ${stats.backend} (${details})`)
      }
      const detail = stats.mode === "text" ? "IR text slots" :
        `KLIB ${stats.front} ms, link ${stats.link} ms, ${stats.mode === "cold" ? stats.files.length + " files" : stats.files.join(", ")}`
      console.log(`[kjs] ${stats.mode} ${stats.total} ms (${detail})`)
      return result
    } catch (error) {
      // A normal diagnostic can be fixed in the same JVM. Never reuse a
      // partially initialized compiler or a crashed linker.
      if (!s?.compiled || !error.diagnostic) await close()
      throw error
    }
  }
  return { build, close }
}
