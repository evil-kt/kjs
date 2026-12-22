import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import ts from "typescript"
import {
  checkDiagnostics, declarationPath, extractHeader, packageName, renderBindings, runtimePath, type Project,
} from "./bindings.js"
import { compileKotlin, kotlinVersion } from "./kotlin.js"

function loadProject(root: string, files: string[]): Project {
  const config = JSON.parse(readFileSync(join(root, "kjs.json"), "utf8"))
  if (typeof config?.module !== "string" || !/^[a-zA-Z_][\w-]*$/.test(config.module) || config.module === "kotlin") {
    throw new Error("Expected a valid module name other than the reserved stdlib name 'kotlin'")
  }
  if (typeof config.kotlinPackage !== "string") throw new Error("Expected kotlinPackage in kjs.json")
  packageName(config.kotlinPackage)
  if (!config.bindings || typeof config.bindings !== "object" || Array.isArray(config.bindings)) {
    throw new Error("Expected bindings to map source files to Kotlin packages")
  }
  for (const [file, pkg] of Object.entries(config.bindings)) {
    if (!files.includes(file) || !/^[\w./-]+\.m?[jt]s$/.test(file) || /\.d\.m?ts$/.test(file)) {
      throw new Error("Invalid or missing JS/TS binding source: " + file)
    }
    if (typeof pkg !== "string") throw new Error("Missing Kotlin package for " + file)
    packageName(pkg)
  }
  const output = config.module + ".mjs"
  if (files.some(f => runtimePath(f) === output || f === declarationPath(output))) {
    throw new Error("Source collides with generated module " + output)
  }
  return config
}

function emitTypeScript(rootNames: string[], src: string, out: string) {
  const program = ts.createProgram(rootNames, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    strict: true,
    allowJs: true,
    checkJs: true,
    verbatimModuleSyntax: true,
    declaration: true,
    noEmitOnError: true,
    types: [],
    rootDir: src,
    // Resolve ./parity.mjs to the fresh Kotlin .d.mts, never to an old dist/.
    rootDirs: [src, out],
    outDir: out,
  })
  checkDiagnostics("TypeScript check failed", ts.getPreEmitDiagnostics(program))
  const emitted = program.emit()
  checkDiagnostics("TypeScript emit failed", emitted.diagnostics)
  if (emitted.emitSkipped) throw new Error("TypeScript did not emit JS")
}

function write(path: string, contents: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

export async function build(projectRoot: string) {
  if (!ts.version.startsWith("6.")) throw new Error("This prototype requires TypeScript 6")
  const root = resolve(projectRoot)
  const src = join(root, "src")
  const files = readdirSync(src, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(src, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort()
  const config = loadProject(root, files)
  const kotlin = files.filter(f => f.endsWith(".kt")).map(f => join(src, f))
  const scripts = files.filter(f => /\.m?[jt]s$/.test(f)).map(f => join(src, f))
  if (!kotlin.length || !scripts.length) throw new Error("Expected Kotlin and JS/TS sources under src/")

  const dist = join(root, "dist")
  const cache = join(root, ".kjs")
  mkdirSync(cache, { recursive: true })
  const work = mkdtempSync(join(cache, "build-"))
  const out = join(work, "dist")
  try {
    const bindings = new Map<string, ReturnType<typeof renderBindings>>()
    for (const file of Object.keys(config.bindings)) {
      const path = join(src, file)
      const header = extractHeader(path, readFileSync(path, "utf8"))
      const code = renderBindings(config, file, header)
      const generated = join(work, "generated", file + ".kt")
      write(join(work, "generated", declarationPath(file)), header)
      write(generated, code.external)
      if (code.helpers) {
        const helpers = join(work, "generated", file + ".keys.kt")
        write(helpers, code.helpers)
        kotlin.push(helpers)
      }
      bindings.set(file, code)
      kotlin.push(generated)
    }

    console.log(`TS ${ts.version} → ${bindings.size} binding(s) → Kotlin/JS ${kotlinVersion}`)
    await compileKotlin(kotlin, config.module, work, out)
    const dts = config.module + ".d.mts"
    if (!existsSync(join(out, dts))) throw new Error(`Missing ${dts}. Export an API with @JsExport.`)
    console.log(`${dts} → strict TS/JS check and emit`)
    emitTypeScript(scripts, src, out)
    for (const [file, early] of bindings) {
      const final = readFileSync(join(out, declarationPath(file)), "utf8")
      const late = renderBindings(config, file, final)
      if (late.external !== early.external || late.helpers !== early.helpers) {
        throw new Error(`Public signature changed after resolving Kotlin: ${file}. Add explicit boundary types.`)
      }
    }

    // Replace only our own output, and only after both compilers have succeeded.
    if (existsSync(dist) && readdirSync(dist).length && !existsSync(join(dist, ".kjs-output"))) {
      throw new Error("Refusing to overwrite an unrelated output directory: " + dist)
    }
    write(join(out, ".kjs-output"), config.module + "\n")
    if (existsSync(dist)) renameSync(dist, join(work, "previous"))
    try {
      renameSync(out, dist)
    } catch (error) {
      if (existsSync(join(work, "previous"))) renameSync(join(work, "previous"), dist)
      throw error
    }
    const generated = join(cache, "generated")
    if (existsSync(generated)) renameSync(generated, join(work, "old-generated"))
    if (bindings.size) renameSync(join(work, "generated"), generated)
    console.log("Built " + dist)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
