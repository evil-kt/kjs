#!/usr/bin/env node
import { parseArgs } from "node:util"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    version: { type: "boolean", short: "v" },
    port: { type: "string" }, host: { type: "string" }, env: { type: "string", short: "e" },
    "kotlin-version": { type: "string" }, platform: { type: "string", multiple: true },
    prepare: { type: "boolean" }, offline: { type: "boolean" }, force: { type: "boolean" }, help: { type: "boolean", short: "h" },
  },
})
if (values.version) {
  console.log(JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8")).version)
  process.exit(0)
}
let [cmd = "help", dir = "."] = positionals
if (cmd === "vite") {
  cmd = positionals[1] ?? "dev"
  dir = positionals[2] ?? "."
}
const [major,minor]=process.versions.node.split(".").map(Number)
if (major<22 || major===22 && minor<14) {
  console.error("[kjs] Node.js "+process.versions.node+" is unsupported. Install Node.js 22.14 or later, then retry kjs setup.")
  process.exit(1)
}
if (values.offline) process.env.KJS_OFFLINE = "1"
const { projectRoot } = await import("../tool/config.mjs")
try {
  if (values.help || cmd === "help") {
    console.log("kjs --version")
    console.log("kjs <init|deps|env|setup|idea|types|check|compile|dev|build|preview|vite> [root] [--env NAME] [--offline] [--force] [--host HOST] [--port PORT]")
    console.log("kjs init [root] [--platform NAME]... [--kotlin-version VERSION]")
    console.log("kjs env [root] [--env NAME]  Show resolved settings, inputs, platforms and dependencies")
    console.log("New project: kotlin + es. Omitted platform in kotlin.json: none.")
    console.log("Defaults: app, src/**/*.kt, library, managed runtime, ES2015 ESM, declarations on, source maps off")
    console.log("kjs check    Check Kotlin and TypeScript without publishing output.dir")
    console.log("kjs compile  Emit selected modules to cache and configured output.dir")
    console.log("kjs build    Build with Vite when configured, otherwise run compile")
    console.log("kjs types [root] [--env NAME]  Prepare declarations and print tsconfig mappings for tsc")
    console.log("kjs idea [root] [--prepare]  Launch IDEA 2026.3 with isolated kjs FIR support")
  } else if (cmd === "idea") {
    process.argv = [...process.argv.slice(0,2), "idea", resolve(dir), ...(values.prepare ? ["--prepare"] : [])]
    await import("../tool/idea-launch.mjs")
  } else if (cmd === "init") {
    const { initialize } = await import("../tool/init.mjs")
    const config = { version: values["kotlin-version"] ?? process.env.KJS_KOTLIN_VERSION,
      platform: values.platform?.length === 1 ? values.platform[0] : values.platform ?? process.env.KJS_PLATFORM }
    console.log(initialize(resolve(dir), config) ? "[kjs] Created kotlin.json" : "[kjs] Keeping existing kotlin.json")
  } else {
    const root = projectRoot(dir)
    const { environmentsAt, selectProject, sources, environmentSettings } = await import("../tool/project.mjs")
    const env = values.env
    const opts = { env, force: values.force, all: !env }
    if (cmd === "deps" && !existsSync(join(root, "kotlin.json"))) {
      const { inspectKotlinPackages } = await import("../lib/packages.js")
      console.log(JSON.stringify(inspectKotlinPackages(root), null, 2))
    } else if (cmd === "deps" || cmd === "env") {
      const {runtimeVersions} = await import("../lib/toolchain.js")
      const {nativeVersion} = await import("../lib/native-stdlib.js")
      const {packageManager} = await import("../lib/runtime-packages.js")
      const manager = cmd === "env" ? packageManager(root).id : undefined
      const graph = environmentsAt(root, { inspect: true })
      const chosen = env ? [selectProject(graph, env)] : graph
      const data = chosen.map(p => cmd === "deps" ? { name: p.name, packages: p.tools.packages } : {
        ...environmentSettings(p), ...sources(p, { allowEmpty: true }), packageManager:manager,
        runtimeLibraries: {
          ...(p.tools.platforms.includes("kotlin") ? {stdlib: {
            ...(p.tools.sharedStdlib ? {package:p.tools.sharedStdlib.name} : {}), version:p.tools.sharedStdlib?.version ??
              (p.tools.kotlin===nativeVersion && p.tools.compilerOptions.target!=="es5" ? runtimeVersions.stdlib : p.tools.kotlin)
          }} : {}),
          ...(p.tools.coroutines ? {coroutines:runtimeVersions.coroutines} : {})
        },
        inputs: p.watches, types: p.platform.types,
        libraries: p.tools.platformLibraries, packages: p.tools.packages })
      console.log(JSON.stringify(cmd === "deps" && chosen.length === 1 ? data[0].packages : data, null, 2))
    } else if (cmd === "types") {
      const { prepareTypes } = await import("../tool/prepare-types.mjs")
      await prepareTypes(root,opts)
    } else if (cmd === "setup") {
      const { setup } = await import("../tool/index.mjs")
      await setup(root, opts)
    } else if (cmd === "check" || cmd === "compile" || (cmd === "build" && !["index.html","vite.config.ts","vite.config.js","vite.config.mjs","vite.config.mts","vite.config.kt"].some(f => existsSync(join(root,f))))) {
      const { compile } = await import("../tool/index.mjs")
      await compile(root, { ...opts, checkOnly:cmd==="check" })
    } else if (["dev", "build", "preview"].includes(cmd)) {
      const vite = await import("vite")
      const { kotlinJs } = await import("../tool/vite.mjs")
      const server = { host: values.host ?? "127.0.0.1" }
      if (values.port) {
        server.port = Number(values.port)
        server.strictPort = true
      }
      let base = {}
      const configPath = join(root, "vite.config.kt")
      if (existsSync(configPath)) {
        const matches = environmentsAt(root).filter(p => sources(p, { allowEmpty: true }).kotlin.includes(configPath))
        if (matches.length !== 1) throw new Error("Include vite.config.kt in exactly one Kotlin environment")
        const { compile } = await import("../tool/index.mjs")
        const { js } = await compile(root, { env: matches[0].name, force: values.force })
        if (!js) throw new Error("vite.config.kt requires JS output")
        const module = await import(pathToFileURL(js).href)
        const config = module.config ?? module.default
        if (!config) throw new Error("Define a public config() or config in vite.config.kt")
        base = typeof config === "function" ? await config({ command: cmd === "build" ? "build" : "serve",
          mode: cmd === "dev" ? "development" : "production" }) : config
        base = { ...base, configFile: false }
      }
      const config = vite.mergeConfig(base, { root, server, preview: server, plugins: [kotlinJs({env, force: values.force})] })
      if (cmd === "build") await vite.build(config)
      else {
        const app = cmd === "dev" ? await vite.createServer(config) : await vite.preview(config)
        if (cmd === "dev") await app.listen()
        app.printUrls()
      }
    } else throw new Error("Unknown command: " + cmd)
  }
} catch (error) {
  console.error("[kjs]", error.message)
  process.exitCode = 1
}
