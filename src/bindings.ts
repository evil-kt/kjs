import { posix } from "node:path"
import ts from "typescript"
import { projection } from "./projection.js"

export interface Project {
  module: string
  kotlinPackage: string
  bindings: Record<string, string>
}

export function checkDiagnostics(phase: string, diagnostics: readonly ts.Diagnostic[]) {
  if (!diagnostics.length) return
  const message = ts.formatDiagnostics(diagnostics, {
    getCurrentDirectory: process.cwd,
    getCanonicalFileName: name => name,
    getNewLine: () => "\n",
  })
  throw new Error(phase + "\n" + message.trimEnd())
}

// This pass must work even when the imported Kotlin module doesn't exist yet.
export function extractHeader(fileName: string, text: string): string {
  const result = ts.transpileDeclaration(text, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  })
  checkDiagnostics("Cannot extract an isolated declaration for " + fileName, result.diagnostics ?? [])
  return result.outputText
}

export function runtimePath(source: string) {
  return source.replace(/\.m?[jt]s$/, ext => ext.startsWith(".m") ? ".mjs" : ".js")
}

export function declarationPath(source: string) {
  return runtimePath(source).replace(/\.m?js$/, ext => ext === ".mjs" ? ".d.mts" : ".d.ts")
}

const keywords = new Set("as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while".split(" "))

function identifier(name: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error("Unsupported Kotlin identifier: " + name)
  return keywords.has(name) ? "`" + name + "`" : name
}

export function packageName(name: string) {
  return name.split(".").map(identifier).join(".")
}

export function renderBindings(project: Project, source: string, header: string) {
  const ast = ts.createSourceFile(declarationPath(source), header, ts.ScriptTarget.Latest, true)
  const names = new Map<string, string>()
  const module = `@file:JsModule(${JSON.stringify("./" + runtimePath(source))})`
  const pkg = "package " + packageName(project.bindings[source])
  const lines: string[] = []
  const exported = (node: ts.Node) => ts.canHaveModifiers(node) &&
    ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)

  function unsupported(node: ts.Node, message: string): never {
    const { line, character } = ast.getLineAndCharacterOfPosition(node.getStart())
    throw new Error(`${ast.fileName}:${line + 1}:${character + 1} (from ${source}): ${message}: ${node.getText()}`)
  }

  const resolve = projection(ast, unsupported)
  const aliases = new Map<string, ts.TypeAliasDeclaration>()
  const keys = new Map<string, string>()
  const views: string[] = []

  // A type imported from the Kotlin output must retain its original Kotlin identity.
  for (const node of ast.statements) {
    if (ts.isImportDeclaration(node)) {
      const mod = node.moduleSpecifier
      const bindings = node.importClause?.namedBindings
      if (!ts.isStringLiteral(mod) || !mod.text.startsWith(".") ||
          posix.join(posix.dirname(source), mod.text) !== project.module + ".mjs" ||
          !bindings || !ts.isNamedImports(bindings) || node.importClause?.name) {
        unsupported(node, "Only named type imports from the Kotlin module are supported")
      }
      for (const spec of bindings.elements) {
        const original = (spec.propertyName ?? spec.name).text
        names.set(spec.name.text, packageName(project.kotlinPackage) + "." + identifier(original))
      }
    } else if (ts.isTypeAliasDeclaration(node)) {
      aliases.set(node.name.text, node)
    } else if (ts.isInterfaceDeclaration(node) && exported(node)) {
      names.set(node.name.text, identifier(node.name.text))
    }
  }

  // Materialize a named, closed mapped type once, even when several APIs use it.
  // Expose only getters. A mapped modifier can change the source property's mutability.
  function aliasType(alias: ts.TypeAliasDeclaration): string {
    const name = alias.name.text
    const result = resolve(alias.type, true)
    if (typeof result === "string") {
      names.set(name, result)
      return result
    }
    const kt = identifier(name)
    names.set(name, kt)
    views.push(`external interface ${kt} {`)
    for (const prop of result) views.push(`    val ${identifier(prop.name)}: ${prop.type}`)
    views.push("}")
    return kt
  }

  function type(node: ts.TypeNode, vars: ReadonlySet<string> = new Set()): string {
    switch (node.kind) {
      case ts.SyntaxKind.BooleanKeyword: return "Boolean"
      case ts.SyntaxKind.NumberKeyword: return "Double"
      case ts.SyntaxKind.StringKeyword: return "String"
      case ts.SyntaxKind.VoidKeyword: return "Unit"
    }
    if (ts.isParenthesizedTypeNode(node)) return type(node.type, vars)
    if (ts.isArrayTypeNode(node)) return `Array<${type(node.elementType, vars)}>`
    if (ts.isUnionTypeNode(node) && node.types.length === 2) {
      const rest = node.types.filter(t => !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword))
      if (rest.length === 1) return `(${type(rest[0], vars)})?`
    }
    if (ts.isTypeReferenceNode(node)) {
      const name = node.typeName.getText()
      if (!node.typeArguments && vars.has(name)) return identifier(name)
      if (!node.typeArguments && names.has(name)) return names.get(name)!
      const alias = aliases.get(name)
      if (alias && !alias.typeParameters && !node.typeArguments) return aliasType(alias)
      if (node.typeArguments?.length === 1 && (name === "Promise" || name === "Array")) {
        return `${name === "Promise" ? "kotlin.js.Promise" : "Array"}<${type(node.typeArguments[0], vars)}>`
      }
    }
    if (ts.isFunctionTypeNode(node) && !node.typeParameters) {
      return `(${parameters(node.parameters, vars, false)}) -> ${type(node.type, vars)}`
    }
    if (!vars.size && (ts.isIndexedAccessTypeNode(node) || ts.isConditionalTypeNode(node) ||
        ts.isTypeReferenceNode(node) && aliases.has(node.typeName.getText()))) {
      const result = resolve(node, false)
      if (typeof result === "string") return result
    }
    return unsupported(node, "Unsupported boundary type")
  }

  function parameters(params: ts.NodeArray<ts.ParameterDeclaration>, vars: ReadonlySet<string>,
                      defaults = true, key?: { param: ts.ParameterDeclaration, type: string }): string {
    return params.map(p => {
      if (!ts.isIdentifier(p.name) || p.name.text === "this" || !p.type || p.dotDotDotToken ||
          (!defaults && p.questionToken)) unsupported(p, "Unsupported parameter")
      const paramType = p === key?.param ? key.type : type(p.type, vars)
      return identifier(p.name.text) + ": " + paramType + (p.questionToken ? " = definedExternally" : "")
    }).join(", ")
  }

  // Preserve the dependency between an argument K and the result Row[K].
  // A raw String would let the caller choose an arbitrary return type.
  function keyedRead(fn: ts.FunctionDeclaration, bound: ts.TypeOperatorNode) {
    const variable = fn.typeParameters![0].name.text
    const owner = bound.type.getText()
    const result = fn.type!
    const args = fn.parameters.filter(p => p.type?.getText() === variable)
    if (bound.operator !== ts.SyntaxKind.KeyOfKeyword || !ts.isTypeReferenceNode(bound.type) ||
        bound.type.typeArguments || !(names.has(owner) || aliases.has(owner)) ||
        !ts.isIndexedAccessTypeNode(result) || result.objectType.getText() !== owner ||
        result.indexType.getText() !== variable || args.length !== 1 || args[0].questionToken) {
      unsupported(fn, "Expected one required key K extends keyof Row and result Row[K]")
    }
    const keyName = owner + "Key"
    if (!keys.has(owner)) {
      if (names.has(keyName) || aliases.has(keyName)) unsupported(fn, "Generated name conflict: " + keyName)
      const fields = resolve(bound.type, true)
      if (typeof fields === "string") unsupported(bound, "Expected a finite record")
      const constants = fields.map(({ name, type }) =>
        `        val ${identifier(name)} = ${keyName}<${type}>(${JSON.stringify(name)})`)
      keys.set(owner, [
        `value class ${keyName}<T> private constructor(val value: String) {`,
        "    companion object {", ...constants, "    }", "}",
      ].join("\n"))
    }
    const argsKt = parameters(fn.parameters, new Set(), true, { param: args[0], type: keyName + "<V>" })
    return `external fun <V> ${identifier(fn.name!.text)}(${argsKt}): V`
  }

  for (const node of ast.statements) {
    if (ts.isImportDeclaration(node) || ts.isTypeAliasDeclaration(node)) continue
    // Declaration emit adds an empty export when private helper types are present.
    if (ts.isExportDeclaration(node) && !node.moduleSpecifier && node.exportClause &&
        ts.isNamedExports(node.exportClause) && !node.exportClause.elements.length) continue
    if (ts.isInterfaceDeclaration(node) && !exported(node)) continue
    if (!exported(node) || ts.canHaveModifiers(node) &&
        ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) {
      unsupported(node, "Expected a named export")
    }
    if (ts.isFunctionDeclaration(node) && node.name && node.type) {
      const params = node.typeParameters ?? []
      const bound = params[0]?.constraint
      if (params.length === 1 && !params[0].default && bound && ts.isTypeOperatorNode(bound)) {
        lines.push(keyedRead(node, bound))
        continue
      }
      if (params.some(p => p.constraint || p.default || p.modifiers)) {
        unsupported(node, "Unsupported generic bound, default or modifier")
      }
      const vars = new Set(params.map(p => p.name.text))
      const generics = vars.size ? "<" + [...vars].map(identifier).join(", ") + "> " : ""
      lines.push(`external fun ${generics}${identifier(node.name.text)}(${parameters(node.parameters, vars)}): ${type(node.type, vars)}`)
    } else if (ts.isInterfaceDeclaration(node) && !node.heritageClauses && !node.typeParameters) {
      lines.push(`external interface ${identifier(node.name.text)} {`)
      for (const member of node.members) {
        if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name) ||
            !member.type || member.questionToken) unsupported(member, "Expected a required interface property")
        const readonly = member.modifiers?.some(m => m.kind === ts.SyntaxKind.ReadonlyKeyword)
        lines.push(`    ${readonly ? "val" : "var"} ${identifier(member.name.text)}: ${type(member.type)}`)
      }
      lines.push("}")
    } else {
      unsupported(node, "Expected a named function or a simple interface")
    }
  }
  // @file:JsModule allows only external declarations, so keys live in a second file.
  return {
    external: [module, pkg, "", ...views, ...lines].join("\n") + "\n",
    helpers: keys.size ? [pkg, "", ...keys.values()].join("\n") + "\n" : "",
  }
}
