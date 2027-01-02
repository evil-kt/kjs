// Resolve the same named contracts as kjs, without emitting or running TS.
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"

const pkg = import.meta.resolve("@evil-kt/kjs/package.json")
const tool = name => import(new URL("tool/" + name + ".mjs", pkg))
const ts = createRequire(pkg)("typescript")
const { projectAt } = await tool("project")
const { typeContext, kotlinResolution } = await tool("typescript")
const { signatureDeclaration } = await tool("infer")
const context = typeContext(projectAt(process.cwd()))
const options = { ...context.options, noEmit: true }
const signatures = JSON.parse(readFileSync(0, "utf8"))
const targets = signatures.map(() => null)
const indices = []
const code = signatures.map((signature, index) => {
  try {
    const declaration = signatureDeclaration(signature, "__signature_" + index)
    indices.push(index)
    return declaration
  } catch {
    // An invalid contract cannot supply a navigation target.
    return ""
  }
}).join("")

// Use the component's directory for package resolution, including nested
// node_modules and the project's tsconfig paths. Keep this file in memory.
const path = resolve(process.argv[1]).replaceAll("\\", "/") + ".kjs-navigation.ts"
const host = ts.createCompilerHost(options)
const load = host.getSourceFile
host.getSourceFile = (file, language, ...args) => file === path
  ? ts.createSourceFile(file, code, language, true)
  : load(file, language, ...args)
Object.assign(host, kotlinResolution(context, path, options, ts.sys))
const program = ts.createProgram([path, ...context.roots], options, host)
const checker = program.getTypeChecker()
for (const [i, statement] of program.getSourceFile(path).statements.entries()) {
  const type = statement.declarationList?.declarations[0]?.type
  if (!type || !ts.isImportTypeNode(type) || !type.isTypeOf || !type.qualifier) continue
  const entry = checker.getSymbolAtLocation(type.qualifier)
  if (!entry) continue
  const symbol = entry.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(entry) : entry
  const name = symbol.valueDeclaration?.name
  if (!name || !ts.isIdentifier(name)) continue
  const file = name.getSourceFile()
  if (!file.isDeclarationFile) continue
  // WebStorm documents normalize CRLF. Both sides count UTF-16 code units.
  const offset = file.text.slice(0, name.getStart(file)).replaceAll("\r\n", "\n").length
  targets[indices[i]] = { file: file.fileName, offset, identifier: name.getText(file) }
}
console.log(JSON.stringify(targets))
