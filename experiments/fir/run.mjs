import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"
import { checkDiagnostics } from "../../lib/bindings.js"
import { compileKotlin, compilePlugin } from "../../lib/kotlin.js"

const root = import.meta.dirname
const source = join(root, "api.ts")
const original = readFileSync(source, "utf8")
const options = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  strict: true, types: [], lib: ["lib.es2022.d.ts"],
}

// Ask TS for candidates at field("|"), then resolve the actual call for each
// candidate without contextual return types. No probe expression is executed.
function inspect() {
  let text = original + '\nfield("")'
  let version = 1
  const service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getScriptFileNames: () => [source],
    getScriptVersion: file => file === source ? String(version) : "0",
    getScriptSnapshot(file) {
      const code = file === source ? text : ts.sys.readFile(file)
      return code === undefined ? undefined : ts.ScriptSnapshot.fromString(code)
    },
    getCurrentDirectory: () => root,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
  })
  try {
    const completions = service.getCompletionsAtPosition(source, text.length - 2, {})
    const keys = completions?.entries.filter(e => e.kind === "string").map(e => e.name) ?? []
    if (!keys.length || keys.some(k => !/^[a-zA-Z_]\w*$/.test(k))) {
      throw new Error("The experiment expects a finite set of identifier keys")
    }
    text = original + "\n" + keys.map(k => "field(" + JSON.stringify(k) + ")").join("\n")
    version++
    checkDiagnostics("TS probe", [
      ...service.getSyntacticDiagnostics(source), ...service.getSemanticDiagnostics(source),
    ])
    const program = service.getProgram()
    const checker = program.getTypeChecker()
    const calls = program.getSourceFile(source).statements.slice(-keys.length)
    return calls.map((call, i) => {
      const type = checker.getTypeAtLocation(call.expression)
      const flags = type.flags
      const kotlin = flags & ts.TypeFlags.Number ? "Double" :
        flags & ts.TypeFlags.String ? "String" : flags & ts.TypeFlags.Boolean ? "Boolean" : null
      if (!kotlin) throw new Error("Unsupported result for " + keys[i] + ": " + checker.typeToString(type))
      return { key: keys[i], typescript: checker.typeToString(type), kotlin }
    })
  } finally {
    service.dispose()
  }
}

const fields = inspect()
console.table(fields)
const work = mkdtempSync(join(root, "../../.kjs/fir-"))
const plugin = join(work, "plugin")
const out = join(work, "out")
const api = join(root, "Api.kt")
try {
  await compilePlugin(join(root, "ProjectionPlugin.kt"), plugin)
  mkdirSync(join(plugin, "META-INF/services"), { recursive: true })
  writeFileSync(join(plugin, "META-INF/services/org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar"),
    "kjs.frontend.Registrar\n")
  writeFileSync(join(plugin, "kjs.properties"),
    ["function=demo.api.field", ...fields.map(f => "key." + f.key + "=" + f.kotlin)].join("\n"))

  await compileKotlin([api, join(root, "Usage.kt")], "probe", work, out, plugin)
  const js = ts.transpileModule(original, { compilerOptions: options }).outputText
  writeFileSync(join(out, "api.mjs"), js)
  const { view } = await import(pathToFileURL(join(out, "probe.mjs")).href)
  const value = view()
  assert.equal(value, "ADA42")
  assert.match(readFileSync(join(out, "probe.d.mts"), "utf8"), /function view\(\): string/)
  console.log("view() =", value, "→ String")

  const bad = join(work, "Invalid.kt")
  writeFileSync(bad, readFileSync(join(root, "invalid.kt.txt")))
  await assert.rejects(compileKotlin([api, bad], "invalid", work, join(work, "invalid"), plugin), error => {
    assert.match(error.message, /initializer type mismatch.*String.*Double/i)
    assert.match(error.message, /unresolved reference.*missing.*String/i)
    assert.equal(error.message.match(/literal TypeScript key/gi)?.length, 2, error.message)
    console.log("K2 已按预期拦截以下调用")
    console.log(error.message.split("\n").slice(1).join("\n"))
    return true
  })
} finally {
  rmSync(work, { recursive: true, force: true })
}
