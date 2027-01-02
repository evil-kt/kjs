// TypeScript owns parsing, symbol resolution and the meaning of library aliases.
// Only the small, pure part of a declaration that can be instantiated on the JVM
// crosses this boundary. An unrecognised node always survives as "unsupported".
import ts from "typescript"
import { createHash } from "node:crypto"
import { dirname, normalize } from "node:path"
import { declarationOrigin } from "./origin.mjs"
import { attachFacts, resultPolicy } from "./declaration-facts.mjs"

export const version = "kjs-ts-3"
export const node = (tag, name = "", ...parts) => [tag, String(name), ...parts]
// The TS library merges the collection declarations across ES versions.
// Only specialize the builtins, never a project-local class with this name.
export const collectionNames = new Map([["jsMap","Map"],["readonlyMap","ReadonlyMap"],
  ["jsSet","Set"],["readonlySet","ReadonlySet"]])
const collectionKinds = new Map(Array.from(collectionNames,([k,v])=>[v,k]))
const libDir = normalize(dirname(ts.getDefaultLibFilePath({})))
export const binaryNames = new Set(["ArrayBuffer","DataView","Int8Array","Uint8Array","Uint8ClampedArray",
  "Int16Array","Uint16Array","Int32Array","Uint32Array","Float32Array","Float64Array"])
export function nativeBinary(symbol,program) {
  if (!binaryNames.has(symbol?.name)) return
  if (symbol.declarations?.some(d=>{
    const source=d.getSourceFile()
    return ts.isInterfaceDeclaration(d) && (program ? program.isSourceFileDefaultLibrary(source) :
      normalize(dirname(source.fileName))===libDir && /lib\.es5\.d\.ts$/.test(source.fileName))
  })) return symbol.name
}
export const containerNames = new Map([["promise","Promise"],["promiseLike","PromiseLike"],["awaited","Awaited"],["asyncIterable","AsyncIterable"],
  ["iterable","Iterable"],["iterator","Iterator"],["iterableIterator","IterableIterator"]])
const containerKinds = new Map(Array.from(containerNames,([k,v])=>[v,k]))
export function nativeContainer(symbol,program) {
  const kind = containerKinds.get(symbol?.name)
  if (!kind || !symbol.declarations?.some(d=>{
    const file=d.getSourceFile()
    return program ? program.isSourceFileDefaultLibrary(file) :
      normalize(dirname(file.fileName))===libDir && /lib\.(?:es5|es2015\.promise|es2015\.iterable|es2018\.asynciterable)\.d\.ts$/.test(file.fileName)
  })) return
  return kind
}
export function nativeCollection(symbol,program) {
  const kind = collectionKinds.get(symbol?.name)
  if (!kind || !symbol.declarations?.some(d => {
    const file=d.getSourceFile()
    return program ? program.isSourceFileDefaultLibrary(file) :
      normalize(dirname(file.fileName))===libDir && file.fileName.endsWith("/lib.es2015.collection.d.ts")
  })) return
  return kind
}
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

export function declarationPlan(program, file, { npm, contract, fixed, apiSymbols = [], owner="", aliases={} } = {}) {
  const checker = program.getTypeChecker()
  const defs = new Map()
  const pending = []
  const bindings = []
  const entries = []
  const named = new Map(), imported = new Map(), sourceSymbols = new Map()
  // A sibling .d.ts and a re-export reached via its source .ts use
  // different checker symbols. Join them only at the original declaration.
  function canonical(sym) {
    if (imported.has(sym)) return sym
    const decl = sym.valueDeclaration ?? sym.declarations?.[0]
    const file = decl?.getSourceFile()
    const symbols = file && sourceSymbols.get(normalize(file.fileName))
    return symbols?.get((decl.name ?? decl).getStart(file)) ?? sym
  }
  let namedDepth = 0
  const stable = id => createHash("sha256").update(id).digest("hex").slice(0,24)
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
    for (const info of apiSymbols) {
      const item = all.find(s=>s.name===info.export)
      if (item && info.type) imported.set(original(item),info)
    }
    for (const symbol of all) if (namespace(symbol)) {
      const members = checker.getExportsOfModule(original(symbol))
      expose(members, symbol.name + ".")
      const byName = new Map(members.map(s=>[s.name,s]))
      for (const info of npm?.[symbol.name]?.symbols ?? []) {
        const target = original(byName.get(info.export))
        if (target && info.type) {
          imported.set(target,info)
          if (!sourceSymbols.has(normalize(info.source.file))) sourceSymbols.set(normalize(info.source.file),new Map())
          sourceSymbols.get(normalize(info.source.file)).set(info.source.offset,target)
        }
      }
    }
  }
  let remaining = 0
  let depth = 0

  // A re-export can resolve to its source .ts or a JS declaration with
  // JSDoc instead of the emitted sibling .d.ts. Ask the checker for facts
  // that have no syntactic TypeNode there.
  function implicit(type, level=0) {
    if (!type || level>12 || --remaining<0) return unsupported("implicit type")
    const child=t=>implicit(t,level+1)
    for (const [flag,name] of [[ts.TypeFlags.StringLike,"string"],[ts.TypeFlags.NumberLike,"number"],
      [ts.TypeFlags.BooleanLike,"boolean"],[ts.TypeFlags.Null,"null"],[ts.TypeFlags.Undefined,"undefined"],
      [ts.TypeFlags.Void,"void"],[ts.TypeFlags.Any,"any"],[ts.TypeFlags.Unknown,"unknown"],[ts.TypeFlags.Never,"never"]])
      if (type.flags & flag) return node(name)
    if (type.flags & ts.TypeFlags.TypeParameter) return node("param",type.symbol.name)
    if (type.isUnion() && type.types.length<=64) return node("union","",...type.types.map(child))
    if (checker.isArrayType(type)) return node(type.symbol?.name==="ReadonlyArray"?"readonlyArray":"array", "",child(checker.getTypeArguments(type)[0]))
    const binary=nativeBinary(type.symbol,program)
    if (binary) return node("binary",binary)
    const containerKind=nativeContainer(type.symbol,program)
    if (containerKind) {
      const args=checker.getTypeArguments(type)
      if (!["promise","promiseLike","awaited"].includes(containerKind) && args.slice(1).some(t=>!(t.flags & ts.TypeFlags.Any)))
        return unsupported("custom iterator return or input")
      return node(containerKind,"",child(args[0]))
    }
    const collection=nativeCollection(type.symbol,program)
    if (collection) return node(collection,"",...checker.getTypeArguments(type).map(child))
    const symbol = type.aliasSymbol ?? type.symbol
    if (symbol?.declarations?.some(isNamed)) {
      const args = type.aliasTypeArguments ?? (type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : [])
      return nominalRef(canonical(symbol),args.map(child))
    }
    if (type.flags & ts.TypeFlags.Object && !type.getCallSignatures().length && type.getProperties().length<=128)
      return node("record","",...type.getProperties().map(p=>node(
        (readOnly(p)?"val":"var")+(p.flags & ts.SymbolFlags.Optional?"?":""),p.name,child(checker.getTypeOfSymbol(p)))))
    return unsupported("implicit type")
  }
  function parameters(decl) {
    return node("params", "", ...decl.parameters.filter(p=>p.name.getText()!=="this").map(p =>
      node(p.dotDotDotToken ? "rest" : p.questionToken || p.initializer ? "optional" : "required",
        ts.isIdentifier(p.name) ? p.name.text : "", p.type ? lower(p.type) : implicit(checker.getTypeAtLocation(p)))))
  }
  function generics(decl) {
    return node("generics", "", ...(decl.typeParameters ?? []).map(t =>
      node(modifier(t, ts.ModifierFlags.Const) ? "const" : "generic", t.name.text,
        t.constraint ? lower(t.constraint) : missing, t.default ? lower(t.default) : missing)))
  }
  function signature(d, resolved) {
    if (!d?.parameters) return unsupported("synthetic signature")
    const receiver=d.parameters.find(p=>p.name.getText()==="this")?.type
    if (receiver && ![ts.SyntaxKind.VoidKeyword,ts.SyntaxKind.UnknownKeyword,ts.SyntaxKind.AnyKeyword].includes(receiver.kind)) {
      // A free receiver repeated only as the callback's this has no bearing
      // on its arguments or return. Never erase a real receiver constraint.
      const symbol=ts.isTypeReferenceNode(receiver) && checker.getSymbolAtLocation(receiver.typeName)
      const param=symbol && d.typeParameters?.find(t=>checker.getSymbolAtLocation(t.name)===symbol)
      function used(n) {
        if (ts.isParameter(n) && n.name.getText()==="this") return false
        return ts.isIdentifier(n) && checker.getSymbolAtLocation(n)===symbol || ts.forEachChild(n,used)
      }
      if (!param || param.constraint || d.parameters.some(used) || d.type && used(d.type) ||
          d.typeParameters.some(t=>t.constraint && used(t.constraint) || t.default && used(t.default)))
        return unsupported("explicit this")
    }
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
    const result = d.type ? lower(d.type) : implicit((resolved ?? checker.getSignatureFromDeclaration(d))?.getReturnType())
    return node("signature", source(d), generics(d), params, result)
  }

  function stableOrigin(decl) {
    const local=!decl.getSourceFile().fileName.replaceAll("\\","/").includes("/node_modules/")
    return (local?owner:"npm")+"#"+declarationOrigin(decl,dirname(file.fileName))
  }
  function symbolKey(p) {
    if (!ts.isPropertySignature(p) || !ts.isComputedPropertyName(p.name)) return
    const type = checker.getTypeAtLocation(p.name.expression)
    const declaration = type.symbol?.declarations?.[0]
    if (declaration && type.flags & ts.TypeFlags.UniqueESSymbol) {
      const id=stableOrigin(declaration)
      return node(p.questionToken ? "optionalBrand" : "brand","brand_"+stable(id))
    }
  }

  function object(members) {
    const fields = new Map()
    const markers = []
    let index
    if (members.length > (namedDepth ? 4096 : 256)) return unsupported("object member budget")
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
      const marker=symbolKey(p)
      if (marker) { markers.push(marker); continue }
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
      if (namedDepth && ts.isMethodSignature(p) && !p.questionToken) {
        const group=fields.get(name)
        if (group?.[0]==="operation") group.push(signature(p))
        else if (!group) fields.set(name,operation(name,"method",[signature(p)]))
        else return unsupported("overlapping member "+name)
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
  for (const [kind,name] of collectionNames) {
    const symbol=checker.resolveName(name,undefined,ts.SymbolFlags.Type,false)
    if (nativeCollection(symbol,program)===kind) scalarTypes[kind]=checker.getDeclaredTypeOfSymbol(symbol)
  }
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
    const raw = original(checker.getSymbolAtLocation(n.typeName ?? n.expression))
    if (!raw) return unsupported("unresolved reference")
    const sym = canonical(raw)
    const declFile=sym.declarations?.[0]?.getSourceFile()?.fileName
    const scope=declFile && (aliases[declFile] ?? aliases[normalize(declFile)])
    if (scope && Object.hasOwn(scope,sym.name)) return node("kotlin",scope[sym.name])
    if (sym.flags & ts.SymbolFlags.TypeParameter) return node("param", sym.name)
    const args = (n.typeArguments ?? []).map(lower)
    const declarations = sym.declarations ?? []
    const builtin = declarations.some(d => program.isSourceFileDefaultLibrary(d.getSourceFile()))
    const binary=builtin && nativeBinary(sym,program)
    if (binary) {
      if (args.length && (args.length!==1 || args[0][0]!=="binary" || args[0][1]!=="ArrayBuffer"))
        return unsupported("typed array buffer constraint")
      return node("binary",binary)
    }
    const containerKind=builtin && nativeContainer(sym,program)
    if (containerKind && args.length===1) return node(containerKind,"",args[0])
    const collection = builtin && nativeCollection(sym,program)
    if (collection) return node(collection,"",...args)
    if (builtin && (sym.name === "Array" || sym.name === "ReadonlyArray") && args.length === 1) {
      return node(sym.name === "Array" ? "array" : "readonlyArray", "", args[0])
    }
    if (builtin && ["Capitalize", "Uncapitalize", "Uppercase", "Lowercase"].includes(sym.name)) {
      return node("intrinsic", sym.name, ...args)
    }
    if (builtin && sym.name === "Function") return node("callable")
    if (imported.has(sym) || namedDepth && !builtin && declarations.some(isNamed))
      return nominalRef(sym,args)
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

  // Keep symbolic class bodies in the same declaration graph as functions.
  // "operation" carries the selected JS operation and the overload set. No
  // runtime value is needed for a reference in a TS type position.
  const isNamed = d => ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isEnumDeclaration(d)
  const inaccessible = d => modifier(d,ts.ModifierFlags.Private) || modifier(d,ts.ModifierFlags.Protected) ||
    d.name && ts.isPrivateIdentifier(d.name)
  function nominalRef(sym,args) {
    const decl = sym.declarations?.find(isNamed)
    if (!decl) return unsupported("unavailable declaration "+sym.name)
    const entry = imported.get(sym)
    const id = entry?.declarationId ?? "decl_"+stable(stableOrigin(decl))
    if (!defs.has(id)) {
      if (defs.size >= 512) return unsupported("declaration budget")
      defs.set(id,null)
      pending.push({id,decl,sym,named:true})
    }
    return node("ref",id,...args)
  }
  function operation(name,kind,signatures) {
    return node("operation",name,node("action",kind),...signatures)
  }
  function membersOf(sym,id) {
    const members = new Map()
    const methods = new Map()
    const actions = new Map()
    const bases = [], brands = []
    const declarations = sym.declarations.filter(isNamed)
    const callable = declarations.some(d=>d.members?.some(ts.isCallSignatureDeclaration))
    for (const d of declarations) {
      if (ts.isEnumDeclaration(d)) {
        // The JS representation stays a primitive. Its enum is a distinct
        // type, never an open number/string or another enum with equal keys.
        return node("tagged","",node("record"),node("brand","private_"+id))
      }
      if (ts.isTypeAliasDeclaration(d)) return lower(d.type)
      for (const clause of d.heritageClauses ?? []) if (clause.token === ts.SyntaxKind.ExtendsKeyword)
        bases.push(...clause.types.map(lower))
      for (const member of d.members) {
        if (modifier(member,ts.ModifierFlags.Static)) continue
        if (ts.isConstructorDeclaration(member)) {
          // When a re-export resolves to a .ts source, parameter properties
          // have not yet been split into fields in a declaration file.
          for (const p of member.parameters) if (ts.isParameterPropertyDeclaration(p,member) && ts.isIdentifier(p.name)) {
            if (inaccessible(p)) { brands.push(node("brand","private_"+id)); continue }
            const access = modifier(p,ts.ModifierFlags.Readonly)?"val":"var"
            members.set(p.name.text,node(access+(p.questionToken?"?":""),p.name.text,
              p.type ? lower(p.type) : implicit(checker.getTypeAtLocation(p))))
          }
          continue
        }
        if (inaccessible(member)) { brands.push(node("brand","private_"+id)); continue }
        const marker=symbolKey(member)
        if (marker) { brands.push(marker); continue }
        if (ts.isCallSignatureDeclaration(member) || ts.isConstructSignatureDeclaration(member)) {
          const key=ts.isCallSignatureDeclaration(member) || !callable ? "invoke" : "newInstance"
          actions.set(key,ts.isCallSignatureDeclaration(member) ? "call":"construct")
          const group=methods.get(key) ?? []
          group.push(signature(member))
          methods.set(key,group)
          continue
        }
        const key=member.name?.text
        if (!key || !/^[A-Za-z_]\w*$/.test(key)) continue
        if (ts.isMethodSignature(member) || ts.isMethodDeclaration(member)) {
          if (member.body && checker.isImplementationOfOverload(member)) continue
          const group=methods.get(key) ?? []
          group.push(signature(member))
          methods.set(key,group)
        } else if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
          const pair = d.members.filter(p=>p.name?.text===key && !inaccessible(p) &&
            modifier(p,ts.ModifierFlags.Static)===modifier(member,ts.ModifierFlags.Static) &&
            (ts.isGetAccessorDeclaration(p)||ts.isSetAccessorDeclaration(p)))
          const value = object(pair)
          if (value[0]==="record") members.set(key,value[2])
        } else if (ts.isPropertySignature(member) || ts.isPropertyDeclaration(member)) {
          const mode=modifier(member,ts.ModifierFlags.Readonly)?"val":"var"
          members.set(key,node(mode+(member.questionToken?"?":""),key,
            member.type ? lower(member.type) : implicit(checker.getTypeAtLocation(member))))
        }
      }
    }
    for (const [name,group] of methods) members.set(name,operation(name,actions.get(name) ?? "method",group))
    const row=node("record","",...members.values())
    const result=brands.length ? node("tagged","",row,...new Map(brands.map(b=>[b[1],b])).values()) : row
    return bases.length ? node("extends","",...bases,result) : result
  }

  function valueOf(symbol,depth=0) {
    if (depth>4 || --remaining<0) return unsupported("value namespace budget")
    const type = checker.getTypeOfSymbolAtLocation(symbol,symbol.valueDeclaration ?? file)
    if (nativeCollection(type.symbol,program) || nativeContainer(type.symbol,program)) return implicit(type)
    const fields = []
    const classDecl = symbol.declarations?.find(ts.isClassDeclaration)
    const calls = type.getCallSignatures()
    const declared = symbol.valueDeclaration?.type
    if (declared && ts.isTypeReferenceNode(declared) && !calls.length && !type.getConstructSignatures().length) {
      const term=lower(declared)
      if (term[0]==="ref" && term[1].startsWith("decl_")) return term
    }
    const ctors = classDecl && modifier(classDecl,ts.ModifierFlags.Abstract) ? [] :
      type.getConstructSignatures().filter(s=>!s.declaration || !inaccessible(s.declaration))
    if (calls.length) fields.push(operation("invoke","call",calls.map(s=>signature(s.declaration,s))))
    if (ctors.length) {
      const overloads = ctors.map(sig=>{
        const d=sig.declaration
        if (!classDecl) return signature(d,sig)
        const parametersOfClass=generics(classDecl)
        const target=nominalRef(symbol,parametersOfClass.slice(2).map(p=>node("param",p[1])))
        const params=d ? parameters(d):node("params")
        if (d && d.parent!==classDecl) {
          // A derived class can inherit a constructor from Base<T>. The
          // checker signature has already substituted the base arguments.
          for (const [i,parameter] of sig.getParameters().entries()) {
            const concrete=implicit(checker.getTypeOfSymbolAtLocation(parameter,file))
            if (params[i+2] && concrete[0]!=="unsupported") params[i+2][2]=concrete
          }
        }
        return node("signature",source(d ?? classDecl),parametersOfClass,params,target)
      })
      fields.push(operation(calls.length?"newInstance":"invoke","construct",overloads))
    }
    const index=checker.getIndexInfoOfType(type,ts.IndexKind.String)
    if (index && !type.getProperty("get") && !type.getProperty("set")) {
      const item=index.declaration?.type ? lower(index.declaration.type) : implicit(index.type)
      const read=program.getCompilerOptions().noUncheckedIndexedAccess ? node("union","",item,node("undefined")) : item
      fields.push(node("operator","get",node("function","",node("string"),read)))
      if (!index.isReadonly) fields.push(node("operator","set",node("function","",node("string"),item,node("void"))))
    }
    const properties = type.getProperties()
    if (properties.length>4096) return unsupported("value member budget")
    for (const p of properties) {
      const name=p.name, decl=p.valueDeclaration ?? p.declarations?.[0]
      if (name==="prototype" || !/^[A-Za-z_]\w*$/.test(name) || !decl || inaccessible(decl)) continue
      const inner=checker.getTypeOfSymbolAtLocation(p,decl)
      const accessors = p.declarations?.filter(d=>!inaccessible(d) && (ts.isGetAccessorDeclaration(d) || ts.isSetAccessorDeclaration(d)))
      if (ts.isEnumMember(decl)) {
        fields.push(node("val",name,nominalRef(symbol,[])))
      } else if (accessors?.length) {
        const row=object(accessors)
        if (row[0]==="record") fields.push(row[2])
      } else if (inner.getConstructSignatures().length || p.flags & ts.SymbolFlags.Namespace) {
        fields.push(node("val",name,valueOf(original(p),depth+1)))
      } else if (inner.getCallSignatures().length) {
        fields.push(operation(name,"method",inner.getCallSignatures().map(s=>signature(s.declaration,s))))
      } else {
        const prop=decl.type ? lower(decl.type) : inner.flags & ts.TypeFlags.NumberLike ? node("number") :
          inner.flags & ts.TypeFlags.StringLike ? node("string") : inner.flags & ts.TypeFlags.BooleanLike ? node("boolean") :
          inner.flags & ts.TypeFlags.Object ? valueOf(p,depth+1) : unsupported("inferred property "+name)
        const readonly=readOnly(p) || (ts.isVariableDeclaration(decl) && decl.parent.flags & ts.NodeFlags.Const)
        fields.push(node((readonly?"val":"var")+(p.flags & ts.SymbolFlags.Optional?"?":""),name,prop))
      }
    }
    return node("record","",...fields)
  }

  function namedSymbol(symbol,info) {
    const decl=symbol.declarations?.find(isNamed)
    const specifier=/^(?:npm\.|node\.|dev\.kjs\.npm\.)/.test(info.module) ? info.runtime : ""
    const identity=kind=>node(kind,info.export,node("module",specifier),node("origin",info.declarationId),
      node("path",info.alias?info.alias+"."+info.export:info.export),
      ...(kind==="type" && info.type?.kind==="class" && info.value?.kind==="constructor"
        ? [node("constructor",info.module+"."+info.export)] : []))
    namedDepth++
    remaining=4096
    if (info.type && decl && !info.type.primitive) {
      const parameters=generics(decl)
      const ref=nominalRef(symbol,parameters.slice(2).map(p=>node("param",p[1])))
      const meta=identity("type")
      if (info.type.baseClass) meta.push(node("baseClass",info.type.baseClass))
      if (info.value?.view && info.type.kind!=="class") meta.push(node("valueImport",info.module+"."+info.export))
      // Re-exports share their declaration, but an export type must never
      // acquire a constructor by sharing an ID with a value import.
      const previous=named.get(info.type.view)?.[2]
      if (previous) meta.push(...previous.slice(2).filter(t=>t[0]==="constructor" || t[0]==="valueImport"))
      named.set(info.type.view,node("named",info.type.view,meta,parameters,ref))
    }
    if (info.value?.view && info.value.kind!=="plugin") {
      const meta=identity("value")
      const containers=info.value.containers ?? []
      let result
      if (containers.length) {
        let type=checker.getTypeOfSymbolAtLocation(symbol,symbol.valueDeclaration ?? file)
        for (const mode of containers)
          type=mode==="nullable"?checker.getNonNullableType(type):checker.getTypeArguments(type)[0]
        result=type.getConstructSignatures().length && type.symbol ? valueOf(type.symbol) : implicit(type)
        meta.push(node("containers",containers.join(".")))
      } else result=valueOf(symbol)
      named.set(info.value.view,node("named",info.value.view,meta,node("generics"),result))
    }
    namedDepth--
  }
  function bind(name, symbol) {
    const type = checker.getTypeOfSymbolAtLocation(symbol, file)
    const calls = type.getCallSignatures()
    if (!calls.length) return
    remaining = 4096
    const signatures = calls.map(sig => signature(sig.getDeclaration(),sig))
    const choice = fixed && entries.length < 256 ? resultPolicy(calls) : null
    const result = choice && signatures[choice.slot][4]
    const namedResult = result?.[0] === "ref" && result[1].startsWith("decl_") ||
      Object.keys(aliases).length>0 && JSON.stringify(result)?.includes('["kotlin",')
    if (choice && !namedResult && signatures[choice.slot][0] === "signature") {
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
    const decl = file.statements.flatMap(d=>ts.isVariableStatement(d)?[...d.declarationList.declarations]:[d])
      .find(d => (ts.isFunctionDeclaration(d)||ts.isVariableDeclaration(d)) && d.name?.text === "__signature")
    const target=decl && checker.getSymbolAtLocation(decl.name)
    if (!target || !checker.getTypeOfSymbolAtLocation(target,decl).getCallSignatures().length)
      return node("invalid","@JsSignature needs a callable export")
    bind("__signature", target)
  } else {
    for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(file))) {
      if (namespace(symbol)) {
        const allowed = npm?.[symbol.name]?.exports
        const target = checker.getAliasedSymbol(symbol)
        for (const member of checker.getExportsOfModule(target)) {
          if ((!allowed || allowed.includes(member.name)) && /^[A-Za-z_]\w*$/.test(member.name)) {
            const info=npm?.[symbol.name]?.symbols?.find(s=>s.export===member.name)
            if (info) namedSymbol(original(member),info)
            if (!info || info.value?.kind==="function") bind(symbol.name + "." + member.name, member)
          }
        }
      } else {
        const info=apiSymbols.find(s=>s.export===symbol.name)
        if (info) {
          const actual=info.global ? checker.resolveName(info.global,file,ts.SymbolFlags.Value,false) : original(symbol)
          if (actual) namedSymbol(actual,info)
        } else bind(symbol.name,symbol)
      }
    }
  }
  for (const {id,decl,sym,named:direct} of pending) {
    namedDepth = direct ? 1 : 0
    remaining = 4096
    const vars = generics(decl)
    let body = direct ? membersOf(sym,id) : ts.isTypeAliasDeclaration(decl) ? lower(decl.type) : object(decl.members)
    if (!direct && ts.isInterfaceDeclaration(decl) && decl.heritageClauses?.length && body[0] !== "unsupported") {
      const bases = decl.heritageClauses.flatMap(c=>c.types.map(lower))
      body = node("extends", "", ...bases, body)
    }
    const guard = body[0] === "record" ? requiredKeys(body.slice(2).filter(p=>!p[0].endsWith("?") && p[0]!=="operator").map(p=>p[1])) : missing
    defs.set(id, node("definition", id, vars, body, node("public",exported.get(sym) ?? ""),guard,
      ...(direct ? [node("identity",imported.get(sym)?.type.view ?? "row_"+stable(id))] : [])))
  }
  // A cycle header only knows the Kotlin ClassId. A mapped return hidden
  // behind an alias may already have been reduced to { field: unknown }.
  // Inspect the completed declaration graph before freezing such a result.
  if (Object.keys(aliases).length) {
    function dependsOnKotlin(type, seen) {
      if (type[0] === "kotlin") return true
      if (type[0] === "ref" && !seen.has(type[1])) {
        seen.add(type[1])
        const declaration = defs.get(type[1])
        if (declaration && dependsOnKotlin(declaration[3],seen)) return true
      }
      return type.slice(2).some(child => dependsOnKotlin(child,seen))
    }
    for (const binding of bindings) for (const sig of binding.slice(2))
      if (sig[5]?.[0]==="fixed" && dependsOnKotlin(sig[4],new Set())) sig.splice(5,1)
  }
  attachFacts(checker, file, entries, node, exported)
  const unchecked = program.getCompilerOptions().noUncheckedIndexedAccess ? "unchecked" : ""
  return node("plan", version, node("definitions", unchecked, ...defs.values()), ...bindings, ...named.values())
}
