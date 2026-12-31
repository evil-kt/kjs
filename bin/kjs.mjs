#!/usr/bin/env node
import { parseArgs } from "node:util"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    version: { type: "boolean", short: "v" },
    backend: { type: "string" }, out: { type: "string", short: "o" },
    klib: { type: "string", multiple: true }, main: { type: "boolean" },
    explain: { type:"boolean" },
    port: { type: "string" }, host: { type: "string" }, env: { type: "string", short: "e" },
    "kotlin-version": { type: "string" }, platform: { type: "string", multiple: true },
    stock: { type: "boolean" }, prepare: { type: "boolean" }, offline: { type: "boolean" }, force: { type: "boolean" }, help: { type: "boolean", short: "h" },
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
try {
  if (["kmr","kmr-js","kmr-full"].includes(values.backend)) {
    const { kmrCommand } = await import("../tool/kmr-backend.mjs")
    await kmrCommand(positionals, values)
  } else if (values.backend || values.out || values.klib || values.main) {
    throw Error("Use --backend=kmr for the experimental compiler and its output options")
  } else if (values.help || cmd === "help") {
    console.log("kjs --version")
    console.log("kjs <init|deps|env|why|setup|idea|types|check|compile|dev|build|preview|vite> [root] [--env NAME] [--offline] [--force] [--host HOST] [--port PORT]")
    console.log("kjs init [root] [--platform NAME]... [--kotlin-version VERSION]")
    console.log("kjs env|deps [root] [--env NAME] [--explain]  Show settings, inputs and dependency origins")
    console.log("kjs why <package|package#export|module|provider> [root] [--env NAME]  Explain selection without loading plugins")
    console.log("New project: kotlin + es. Omitted platform in kotlin.json: none.")
    console.log("Defaults: app, src/**/*.kt, library, auto runtime (JAVA_HOME, PATH, then managed JRE), ES2015 ESM, declarations on, source maps off")
    console.log("kjs check    Check Kotlin and TypeScript without publishing output.dir")
    console.log("kjs compile --backend=kmr-js  Run the JS backend with a separate KMR library")
    console.log("kjs compile --backend=kmr-full  Run the compiler rebuilt from Common Kotlin sources")
    console.log("kjs compile --backend=kmr [root | file.kt ...] [-o file.mjs] [--main]  Experimental Common Kotlin backend")
    console.log("kjs compile  Emit selected modules to cache and configured output.dir")
    console.log("kjs build    Build with Vite when configured, otherwise run compile")
    console.log("--stock      Accepted for compatibility. The original Kotlin compiler is now the default.")
    console.log("kjs types [root] [--env NAME]  Prepare declarations and print tsconfig mappings for tsc")
    console.log("kjs idea [root] [--prepare]  Launch stock IDEA 2026.3 with the kjs plugin")
  } else if (cmd === "idea") {
    process.argv = [...process.argv.slice(0,2), "idea", resolve(dir), ...(values.prepare ? ["--prepare"] : [])]
    await import("../tool/idea-launch.mjs")
  } else if (cmd === "init") {
    const { initialize } = await import("../tool/init.mjs")
    const config = { version: values["kotlin-version"] ?? process.env.KJS_KOTLIN_VERSION,
      platform: values.platform?.length === 1 ? values.platform[0] : values.platform ?? process.env.KJS_PLATFORM }
    console.log(initialize(resolve(dir), config) ? "[kjs] Created kotlin.json" : "[kjs] Keeping existing kotlin.json")
  } else {
    const query=cmd==="why" ? positionals[1] : undefined
    if (cmd==="why" && !query) throw Error("Usage: kjs why <package|package#export|module|provider> [root] [--env NAME]")
    const { projectRoot } = await import("../tool/config.mjs")
    const root = projectRoot(query ? positionals[2] ?? "." : dir)
    const { environmentsAt, selectProject, sources, environmentSettings } = await import("../tool/project.mjs")
    const env = values.env
    const opts = { env, force: values.force, all: !env }
    if (cmd === "deps" && !values.explain && !existsSync(join(root, "kotlin.json"))) {
      const { inspectKotlinPackages } = await import("../lib/packages.js")
      console.log(JSON.stringify(inspectKotlinPackages(root), null, 2))
    } else if (cmd === "deps" || cmd === "env" || cmd === "why") {
      const {runtimeVersions} = await import("../lib/toolchain.js")
      const {nativeVersion} = await import("../lib/native-stdlib.js")
      const {packageManager} = await import("../lib/runtime-packages.js")
      const manager = cmd === "env" ? packageManager(root).id : undefined
      const explain=values.explain || !!query
      const graph = environmentsAt(root, { inspect: true, explain })
      const chosen = env ? [selectProject(graph, env)] : graph
      const {explainEnvironment} = explain ? await import("../tool/explain.mjs") : {}
      const data = chosen.map(p => cmd !== "env" ? { name: p.name, packages: p.tools.packages, ...(p.localKlibs.length ? {localKlibs:p.localKlibs} : {}) } : {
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
      const result = query ? chosen.map(p=>explainEnvironment(p,query)) :
        explain ? data.map((item,i)=>({...item,explanation:explainEnvironment(chosen[i])})) :
        cmd === "deps" && chosen.length === 1 ? data[0].packages : data
      console.log(JSON.stringify(result, null, 2))
      if (query && !result.some(item=>item.matched)) process.exitCode=1
    } else if (cmd === "types") {
      const { prepareTypes } = await import("../tool/prepare-types.mjs")
      await prepareTypes(root,opts)
    } else if (cmd === "setup") {
      const { setup } = await import("../tool/index.mjs")
      await setup(root, opts)
    } else if (cmd === "check" || cmd === "compile" || (cmd === "build" && !["index.html","vite.config.ts","vite.config.js","vite.config.mjs","vite.config.mts","vite.config.kt"].some(f => existsSync(join(root,f))))) {
      const { compile } = await import("../tool/index.mjs")
      await compile(root, { ...opts, checkOnly:cmd==="check", standalone:cmd==="check" ? undefined : true })
    } else if (["dev", "build", "preview"].includes(cmd)) {
      const vite = await import("vite")
      const { kotlinJs } = await import("../tool/vite.mjs")
      const server = { host: values.host ?? "127.0.0.1" }
      if (values.port) {
        server.port = Number(values.port)
        server.strictPort = true
      }
      const kotlin=existsSync(join(root,"vite.config.kt")) ?
        (await import("../tool/vite-config.mjs")).kotlinConfig(root,cmd,values.force) : null
      const appPlugin=kotlinJs({env,force:values.force,configController:kotlin?.controller})
      // An existing vite.config.ts may already register kotlinJs().
      appPlugin.apply=config=>!(config.plugins ?? []).flat(Infinity)
        .some(plugin=>plugin && plugin!==appPlugin && plugin.name===appPlugin.name)
      const inline=base=>vite.mergeConfig(base,{root,server,preview:server,
        ...(kotlin ? {configFile:false} : {}),
        plugins:[...(kotlin && cmd==="dev" ? [kotlin.plugin(inline)] : []),appPlugin]})
      const config=inline(kotlin ? await kotlin.load() : {})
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
