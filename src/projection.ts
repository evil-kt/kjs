import ts from "typescript"

type Fail = (node: ts.Node, reason: string) => never
type Fields = { name: string, type: string }[]

// Bind just this declaration file. The Kotlin module may not exist until the
// next pass. Never resolve a missing Kotlin class as "any" inside a conditional.
function bind(ast: ts.SourceFile, fail: Fail) {
  const imported = ast.statements.find(ts.isImportDeclaration)
  if (imported) fail(imported, "Computed types currently need a self-contained TS header")
  const options: ts.CompilerOptions = {
    strict: true, noResolve: true, noEmit: true, types: [],
    target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts"],
  }
  const host = ts.createCompilerHost(options)
  const load = host.getSourceFile
  host.getSourceFile = (file, ...args) => file === ast.fileName ? ast : load(file, ...args)
  const program = ts.createProgram([ast.fileName], options, host)
  const [error] = program.getSemanticDiagnostics(ast)
  if (error) fail(ast, `TS${error.code} ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}`)
  return program.getTypeChecker()
}

export function scalar(t: ts.Type): string | undefined {
  if (t.flags & ts.TypeFlags.Boolean) return "Boolean"
  if (t.flags & ts.TypeFlags.String) return "String"
  if (t.flags & ts.TypeFlags.Number) return "Double"
  if (t.isUnion() && t.types.some(x => x.flags & ts.TypeFlags.Null)) {
    const rest = t.getNonNullableType()
    // Dropping undefined as well as null would change the JS contract.
    if (rest !== t && !t.types.some(x => x.flags & ts.TypeFlags.Undefined)) {
      const base = scalar(rest)
      if (base) return `(${base})?`
    }
  }
  return undefined
}

export function projection(ast: ts.SourceFile, fail: Fail) {
  let checker: ts.TypeChecker | undefined
  function resolve(node: ts.TypeNode, allowRecord: boolean): string | Fields {
    const ck = checker ??= bind(ast, fail)
    const t = ck.getTypeFromTypeNode(node)
    const primitive = scalar(t)
    if (primitive) return primitive
    if (!allowRecord || t.isUnion() || !(t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) ||
        ck.getIndexInfosOfType(t).length || t.getCallSignatures().length || t.getConstructSignatures().length) {
      fail(node, "Cannot project type " + ck.typeToString(t))
    }
    const props = ck.getPropertiesOfType(t)
    if (!props.length) fail(node, "Expected a nonempty, finite record")
    return props.map(prop => {
      const name = prop.getName()
      if (prop.flags & ts.SymbolFlags.Optional) fail(node, `Optional property '${name}' needs JS presence semantics`)
      if (name.startsWith("__@") || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        fail(node, "Expected a string identifier for property " + name)
      }
      const field = ck.getTypeOfSymbol(prop)
      const type = scalar(field)
      if (!type) fail(node, `Cannot project property '${name}' of type ${ck.typeToString(field)}`)
      return { name, type }
    })
  }
  return resolve
}
