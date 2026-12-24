// TypeScript owns parsing, symbol resolution and the meaning of library aliases.
// Only the small, pure part of a declaration that can be instantiated on the JVM
// crosses this boundary. An unrecognised node always survives as "unsupported".
import ts from "typescript"
import { attachFacts, resultPolicy } from "./declaration-facts.mjs"

export const version = "kjs-ts-3"
export const node = (tag, name = "", ...parts) => [tag, String(name), ...parts]
const missing = node("missing")
const unsupported = why => node("unsupported", why)

// Lengths count UTF-16 code units in JS and Kotlin. No JSON runtime is needed
// on either compiler classpath (the IDE and the embeddable compiler differ).
export function encodeTree(tree) {
  const out = []
  function write([tag, text, ...parts]) {
    out.push(tag, ":", parts.length, ":", text.length, ":", text)
    parts.forEach(write)
  }
  write(tree)
  return out.join("")
}

const keywords = new Map(["string", "number", "boolean", "void", "undefined", "never", "unknown", "any", "object"]
  .map(k => [ts.SyntaxKind[k[0].toUpperCase() + k.slice(1) + "Keyword"], k]))
const modifier = (n, flag) => !!(ts.getCombinedModifierFlags(n) & flag)
export function readOnly(symbol) {
  const ds = symbol.declarations ?? []
  // Mapped symbols retain the *original* declaration for navigation, even
  // when a -readonly modifier removed its write restriction.
  const flags = ts.getCheckFlags(symbol)
  if (flags & ts.CheckFlags.Mapped) return !!(flags & ts.CheckFlags.Readonly)
  return !!(flags & ts.CheckFlags.Readonly) ||
    ds.some(d => modifier(d, ts.ModifierFlags.Readonly)) ||
    (ds.some(ts.isGetAccessorDeclaration) && !ds.some(ts.isSetAccessorDeclaration))
}

function source(d) {
  const f = d.getSourceFile()
  const at = f.getLineAndCharacterOfPosition(d.getStart(f))
  return f.fileName + ":" + (at.line + 1) + ":" + (at.character + 1)
}

export function declarationPlan(program, file, { npm, contract, fixed } = {}) {
  const checker = program.getTypeChecker()
  const defs = new Map()
  const pending = []
  const bindings = []
  const entries = []
  const exported = new Map()
  const original = s => s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s
  const namespace = symbol => symbol.declarations?.some(d=>ts.isNamespaceExport(d) ||
    (ts.isExportSpecifier(d) && npm && Object.hasOwn(npm,symbol.name)))
  function expose(symbols, prefix = "") {
    for (const item of symbols) {
      const target = original(item)
      if ((target.flags & ts.SymbolFlags.Type) && /^[A-Za-z_]\w*$/.test(item.name)) {
        exported.set(target, prefix + item.name)
      }
    }
  }
  // Resolve public names independently of the value import filter. A type
  // returned by an imported function need not itself be a runtime export.
  if (!contract) {
    const all = checker.getExportsOfModule(checker.getSymbolAtLocation(file))
    expose(all)
    for (const symbol of all) if (namespace(symbol)) {
      expose(checker.getExportsOfModule(original(symbol)), symbol.name + ".")
    }
  }
  let remaining = 0
  let depth = 0

  function parameters(decl) {
    return node("params", "", ...decl.parameters.map(p =>
      node(p.dotDotDotToken ? "rest" : p.questionToken || p.initializer ? "optional" : "required",
        ts.isIdentifier(p.name) ? p.name.text : "", lower(p.type))))
  }
  function generics(decl) {
    return node("generics", "", ...(decl.typeParameters ?? []).map(t =>
      node(modifier(t, ts.ModifierFlags.Const) ? "const" : "generic", t.name.text,
        t.constraint ? lower(t.constraint) : missing, t.default ? lower(t.default) : missing)))
  }
  function signature(d, resolved) {
    if (!d?.parameters || d.parameters.some(p => p.name.getText() === "this")) return unsupported("explicit this or synthetic signature")
    const params=parameters(d)
    // A value typed via a function alias can have a generic parameter that
    // has already been bound by the surrounding declaration, e.g. Hook<T=any>.
    if (resolved) for (const [i, p] of params.slice(2).entries()) {
      if (p[2][0] !== "param" || d.typeParameters?.some(type=>type.name.text === p[2][1])) continue
      const symbol = resolved.getParameters()[i]
      if (!symbol) continue
      const type = checker.getTypeOfSymbolAtLocation(symbol,file)
      for (const [flag,name] of [[ts.TypeFlags.Any,"any"],[ts.TypeFlags.Unknown,"unknown"],[ts.TypeFlags.String,"string"],
        [ts.TypeFlags.Number,"number"],[ts.TypeFlags.Boolean,"boolean"]]) {
        if (type.flags & flag) p[2] = node(name)
      }
    }
    return node("signature", source(d), generics(d), params, lower(d.type))
  }

  function object(members) {
    const fields = new Map()
    const markers = []
    let index
    if (members.length > 256) return unsupported("object member budget")
    for (const p of members) {
      if (ts.isIndexSignatureDeclaration(p)) {
        if (index || p.parameters.length !== 1 || p.parameters[0].type?.kind !== ts.SyntaxKind.StringKeyword)
          return unsupported("complex index signature")
        index = p
        continue
      }
      if (ts.isCallSignatureDeclaration(p)) {
        if (p.typeParameters?.length || p.parameters.some(d => d.questionToken ||
            d.name.getText() === "this") || fields.has("invoke")) return unsupported("complex call signature")
        const call = node("fn","",parameters(p),lower(p.type))
        if (members.length === 1) return call
        fields.set("invoke",node("operator","invoke",call))
        continue
      }
      if (ts.isPropertySignature(p) && ts.isComputedPropertyName(p.name)) {
        const type = checker.getTypeAtLocation(p.name.expression)
        const declaration = type.symbol?.declarations?.[0]
        if (declaration && type.flags & ts.TypeFlags.UniqueESSymbol) {
          markers.push(node(p.questionToken ? "optionalBrand" : "brand", source(declaration)))
          continue
        }
      }
      if (!p.name || (!ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name))) return unsupported("computed property or index signature")
      const name = p.name.text
      if (ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)) {
        const group = members.filter(m => m.name && m.name.text === name)
        const getter = group.find(ts.isGetAccessorDeclaration)
        const setter = group.find(ts.isSetAccessorDeclaration)
        if (!getter || group.length !== 1 + Number(!!setter)) return unsupported("unpaired accessor " + name)
        if (!fields.has(name)) fields.set(name, setter
          ? node("var",name,lower(getter.type),lower(setter.parameters[0]?.type))
          : node("val",name,lower(getter.type)))
        continue
      }
      if (fields.has(name)) return unsupported("overloaded member " + name)
      if (ts.isMethodSignature(p) && !p.questionToken) {
        fields.set(name, node("method", name, signature(p)))
      } else if (ts.isPropertySignature(p)) {
        const mode = modifier(p, ts.ModifierFlags.Readonly) ? "val" : "var"
        fields.set(name, node(mode + (p.questionToken ? "?" : ""), name, lower(p.type)))
      } else return unsupported("accessor or non-record member " + name)
    }
    const record = node("record", "", ...fields.values())
    if (index) {
      if (markers.length || fields.has("get") || fields.has("set")) return unsupported("overlapping index signature")
      return node("dictionary",modifier(index,ts.ModifierFlags.Readonly)?"readonly":"",lower(index.type),record)
    }
    return markers.length ? node("tagged", "", record, ...markers) : record
  }

  // Closed structural tests can often be disproved without solving their
  // generics. Only emit necessary conditions: satisfying these is never
  // sufficient to assume that a conditional's positive arm applies.
  const facts = new Map()
  const scalarTypes = { array: checker.createArrayType(checker.getAnyType()), string: checker.getStringType(),
    number: checker.getNumberType(), boolean: checker.getBooleanType() }
  const callable = checker.resolveName("Function", undefined, ts.SymbolFlags.Type, false)
  if (callable) scalarTypes.function = checker.getDeclaredTypeOfSymbol(callable)
  function requiredKeys(names) {
    const required = names.filter(n => !n.startsWith("__@") &&
      !["toString","constructor","valueOf","hasOwnProperty","isPrototypeOf","toLocaleString","propertyIsEnumerable"].includes(n))
      .slice(0,8)
    if (!required.length) return missing
    const excluded = Object.keys(scalarTypes).filter(key=>required.some(name=>!checker.getPropertyOfType(scalarTypes[key],name)))
    return node("requires",excluded.join(","),...required.map(n=>node("key",n)))
  }
  function requirement(t) {
    if (facts.has(t)) return facts.get(t)
    if (t.isUnion() && t.types.length < 32) return node("anyGuard","",...t.types.map(requirement))
    if (!(t.flags & ts.TypeFlags.Object) || t.getCallSignatures().length) return missing
    const result = requiredKeys(checker.getPropertiesOfType(t).filter(p => !(p.flags & ts.SymbolFlags.Optional)).map(p=>p.name))
    facts.set(t,result)
    return result
  }
  function opaque(n, message) {
    const facts = ts.isTypeNode(n) ? requirement(checker.getTypeAtLocation(n)) : missing
    return node("unsupported",message,facts)
  }

  // Resolve symbols, including renamed imports, before looking at builtins.
  // Pick, Record, Omit, etc. normally need no special rule: lower their actual
  // definitions in the selected TS lib, just like user-authored mapped aliases.
  function reference(n) {
    const sym = original(checker.getSymbolAtLocation(n.typeName ?? n.expression))
    if (!sym) return unsupported("unresolved reference")
    if (sym.flags & ts.SymbolFlags.TypeParameter) return node("param", sym.name)
    const args = (n.typeArguments ?? []).map(lower)
    const declarations = sym.declarations ?? []
    const builtin = declarations.some(d => program.isSourceFileDefaultLibrary(d.getSourceFile()))
    if (builtin && (sym.name === "Array" || sym.name === "ReadonlyArray") && args.length === 1) {
      return node(sym.name === "Array" ? "array" : "readonlyArray", "", args[0])
    }
    if (builtin && ["Capitalize", "Uncapitalize", "Uppercase", "Lowercase"].includes(sym.name)) {
      return node("intrinsic", sym.name, ...args)
    }
    if (builtin && sym.name === "Function") return node("callable")
    if (declarations.length !== 1) return opaque(n,"merged declaration " + sym.name)
    const decl = declarations[0]
    if (ts.isClassDeclaration(decl) && decl.members.length && decl.members.every(m=>modifier(m, ts.ModifierFlags.Private) && m.questionToken)) {
      return node("tagged", "",node("record"),node("privateBrand",source(decl)))
    }
    if (!ts.isTypeAliasDeclaration(decl) && !ts.isInterfaceDeclaration(decl)) return opaque(n,"nominal type " + sym.name)
    const id = source(decl) + ":" + sym.name
    if (!defs.has(id)) {
      if (defs.size >= 512) return unsupported("declaration budget")
      // Visit breadth first so a large transitive library cannot consume every
      // declaration slot before we have seen the next exported function.
      defs.set(id, null)
      pending.push({id,decl,sym})
    }
    return node("ref", id, ...args)
  }
  function literal(lit) {
    if (ts.isStringLiteralLike(lit)) return node("text", lit.text)
    if (ts.isNumericLiteral(lit)) return node("numeric", lit.text)
    if (lit.kind === ts.SyntaxKind.TrueKeyword || lit.kind === ts.SyntaxKind.FalseKeyword) return node("bool", lit.getText())
    if (lit.kind === ts.SyntaxKind.NullKeyword) return node("null")
    return unsupported("literal " + ts.SyntaxKind[lit.kind])
  }
  function lower(n) {
    if (!n) return unsupported("implicit type")
    if (--remaining < 0 || depth >= 48) return unsupported("declaration budget")
    depth++
    try { return expression(n) }
    finally { depth-- }
  }
  function expression(n) {
    if (n.kind === ts.SyntaxKind.SymbolKeyword) return node("symbol")
    if (n.kind === ts.SyntaxKind.BigIntKeyword) return node("bigint")
    const k = keywords.get(n.kind)
    if (k) return node(k)
    if (ts.isParenthesizedTypeNode(n)) return lower(n.type)
    if (ts.isLiteralTypeNode(n)) return literal(n.literal)
    if (ts.isTypeReferenceNode(n) || ts.isExpressionWithTypeArguments(n)) return reference(n)
    if (ts.isArrayTypeNode(n)) return node("array", "", lower(n.elementType))
    if (ts.isTupleTypeNode(n)) {
      if (n.elements.length === 1 && ts.isRestTypeNode(n.elements[0])) return node("spreadTuple","",lower(n.elements[0].type))
      return node("tuple", "", ...n.elements.map(e =>
        ts.isNamedTupleMember(e) && !e.questionToken && !e.dotDotDotToken ? lower(e.type) : lower(e)))
    }
    if (ts.isTypeLiteralNode(n)) return object(n.members)
    if (ts.isUnionTypeNode(n) || ts.isIntersectionTypeNode(n)) {
      if (n.types.length > 64 && !n.types.every(ts.isLiteralTypeNode)) return unsupported("union budget")
      // A tuple can refer back to its own alias. Do not force its elements
      // merely to read disjoint named properties of the other constituent.
      if (ts.isIntersectionTypeNode(n) && n.types.length === 2 && n.types.some(ts.isTupleTypeNode)) {
        const tuple = n.types.find(ts.isTupleTypeNode)
        const other = n.types.find(t => t !== tuple)
        const array = checker.getTypeAtLocation(tuple)
        const named = checker.getTypeAtLocation(other)
        const fields = checker.getPropertiesOfType(named)
        if (fields.length && !checker.getIndexInfosOfType(named).length &&
            fields.every(p => !checker.getPropertyOfType(array,p.name) && !/^\d+$/.test(p.name)))
          return node("tupleView", "", lower(other), lower(tuple))
      }
      return node(ts.isUnionTypeNode(n) ? "union" : "intersection", "", ...n.types.map(lower))
    }
    if (ts.isTypeOperatorNode(n)) {
      if (n.operator === ts.SyntaxKind.KeyOfKeyword) return node("keys", "", lower(n.type))
      if (n.operator === ts.SyntaxKind.ReadonlyKeyword) {
        const [tag, , ...parts] = lower(n.type)
        if (tag === "spreadTuple") return node("spreadTuple","readonly",...parts)
        if (tag === "array" || tag === "tuple") return node(tag === "tuple" ? "readonlyTuple" : "readonlyArray", "", ...parts)
      }
    }
    if (ts.isIndexedAccessTypeNode(n)) {
      const object = lower(n.objectType), key = lower(n.indexType)
      return object[0] === "unsupported" ? opaque(n,"indexed " + object[1]) : node("index","",object,key)
    }
    if (ts.isMappedTypeNode(n)) {
      const flag = token => token ? token.kind === ts.SyntaxKind.MinusToken ? "-" : "+" : "="
      return node("map", n.typeParameter.name.text, lower(n.typeParameter.constraint),
        n.nameType ? lower(n.nameType) : missing, lower(n.type), node("modifiers", flag(n.readonlyToken) + flag(n.questionToken)))
    }
    if (ts.isFunctionTypeNode(n) && !n.typeParameters) return node("fn", "", parameters(n), lower(n.type))
    if (ts.isConditionalTypeNode(n)) return node("if", "", lower(n.checkType), lower(n.extendsType), lower(n.trueType), lower(n.falseType))
    if (ts.isInferTypeNode(n) && !n.typeParameter.constraint) return node("infer", n.typeParameter.name.text)
    if (ts.isTemplateLiteralTypeNode(n)) return node("template", n.head.text,
      ...n.templateSpans.map(s => node("span", s.literal.text, lower(s.type))))
    if (ts.isTypePredicateNode(n) && !n.assertsModifier) return node("boolean")
    return unsupported(ts.SyntaxKind[n.kind])
  }

  function bind(name, symbol) {
    const type = checker.getTypeOfSymbolAtLocation(symbol, file)
    const calls = type.getCallSignatures()
    if (!calls.length) return
    remaining = 4096
    const signatures = calls.map(sig => signature(sig.getDeclaration(),sig))
    const choice = fixed && entries.length < 256 ? resultPolicy(calls) : null
    if (choice && signatures[choice.slot][0] === "signature") {
      const { slot, policy } = choice
      const resolved = calls[slot].getReturnType()
      const prepared = fixed(checker, name, resolved, policy)
      if (prepared) {
        signatures[slot].push(prepared)
        const result = prepared[2]
        if (result?.[0] === "record" && result[1] && result.length <= 130) {
          for (const prop of result.slice(2)) {
            if (prop[0] !== "remoteMethod") continue
            const symbol = resolved.getProperty(prop[1])
            const methods = symbol && checker.getTypeOfSymbol(symbol).getCallSignatures()
            if (methods?.length) bindings.push(node("binding", result[1] + "." + prop[1],
              ...methods.map(method => signature(method.getDeclaration()))))
          }
        }
      }
    }
    if (entries.length < 512) entries.push({ calls, signatures })
    bindings.push(node("binding", name, ...signatures))
  }

  if (contract) {
    const decl = file.statements.find(d => ts.isFunctionDeclaration(d) && d.name?.text === "__signature")
    bind("__signature", checker.getSymbolAtLocation(decl.name))
  } else {
    for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(file))) {
      if (namespace(symbol)) {
        const allowed = npm?.[symbol.name]?.exports
        const target = checker.getAliasedSymbol(symbol)
        for (const member of checker.getExportsOfModule(target)) {
          if ((!allowed || allowed.includes(member.name)) && /^[A-Za-z_]\w*$/.test(member.name)) bind(symbol.name + "." + member.name, member)
        }
      } else bind(symbol.name, symbol)
    }
  }
  for (const {id,decl,sym} of pending) {
    remaining = 4096
    const vars = generics(decl)
    let body = ts.isTypeAliasDeclaration(decl) ? lower(decl.type) : object(decl.members)
    if (ts.isInterfaceDeclaration(decl) && decl.heritageClauses?.length && body[0] !== "unsupported") {
      const bases = decl.heritageClauses.flatMap(c=>c.types.map(lower))
      body = node("extends", "", ...bases, body)
    }
    const guard = body[0] === "record" ? requiredKeys(body.slice(2).filter(p=>!p[0].endsWith("?") && p[0]!=="operator").map(p=>p[1])) : missing
    defs.set(id, node("definition", id, vars, body, node("public",exported.get(sym) ?? ""),guard))
  }
  attachFacts(checker, file, entries, node, exported)
  const unchecked = program.getCompilerOptions().noUncheckedIndexedAccess ? "unchecked" : ""
  return node("plan", version, node("definitions", unchecked, ...defs.values()), ...bindings)
}
