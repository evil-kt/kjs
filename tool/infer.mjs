import { createHash } from "node:crypto"
import { join, normalize } from "node:path"
import ts from "typescript"
import { kotlinResolution } from "./typescript.mjs"
import { binaryNames, nativeBinary, containerNames, collectionNames, declarationPlan, nativeCollection, nativeContainer, node, readOnly } from "./type-ir.mjs"
import { ScriptSnapshots } from "./snapshots.mjs"
import { projected } from "./type-wire.mjs"

// Serve declaration text only. Each probe is a virtual TS call, never evaluated.
const options = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true,
  types: [], lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], noEmit: true,
}
const identifier = /^[a-zA-Z_][a-zA-Z_0-9]*$/
const message = diag => `TS${diag.code} ${ts.flattenDiagnosticMessageText(diag.messageText, " ")}`

// The checker uses a write access location to select an instantiated setter
// type. Looking at the parameter declaration alone would return the unbound S
// of a generic Box<T, S>. This source file is parsed only, never run.
const writeSite = ts.createSourceFile("write.ts", 'box["value"] = 0', ts.ScriptTarget.Latest, true)
  .statements[0].expression.left.argumentExpression

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24)
// Checker-owned class IDs also survive in KLIB linkdata. Two modules can
// expose the same recursive TS declaration through identical probe text.
const projectionDigest = (options, value) => digest(options.projectionModule ? [options.projectionModule, value] : value)

// A lazy row may reach a type-mismatch diagnostic before anyone has asked
// for its members. Retain a small syntax-only hint. Never walk or resolve
// child types for a message, and never use hints in assignability checks.
function diagnosticOutline(type) {
  const node = type.symbol?.declarations?.[0]
  if (!node || !ts.isTypeLiteralNode(node)) return
  const fields = []
  for (const m of node.members.slice(0,7)) {
    if (!ts.isPropertySignature(m) || !ts.isIdentifier(m.name)) continue
    const t = m.type?.kind
    const kind = t===ts.SyntaxKind.StringKeyword?"string":t===ts.SyntaxKind.NumberKeyword?"number":
      t===ts.SyntaxKind.BooleanKeyword?"boolean":t===ts.SyntaxKind.AnyKeyword?"dynamic":"pending"
    const ro = m.modifiers?.some(a=>a.kind===ts.SyntaxKind.ReadonlyKeyword)
    fields.push([(ro?"val":"var")+(m.questionToken?"?":""),m.name.text,[kind,""]])
  }
  if (fields.length) return ["preview","",...fields]
}
const prelude = 'import * as api from "./__kjs_boundary__.js"\ndeclare function __input<T>(): T\n' +
  'declare function __output<F extends (...args: any[]) => any>(fn: F): ReturnType<F>\n' +
  'declare function __inputs<F extends (...args: any[]) => any>(fn: F): Parameters<F>\n' +
  'declare enum __KjsInt { General }\n'

// An intersection with a marker object changes both "T extends object" and
// keyof number. An ambient numeric enum carries provenance without either.
function kotlinInteger(t) {
  const symbol = t.symbol?.flags & ts.SymbolFlags.EnumMember ? t.symbol.parent : t.symbol
  return symbol?.name === "__KjsInt" &&
    symbol?.declarations?.some(d => ts.isEnumDeclaration(d) && d.getSourceFile().fileName.endsWith("__kjs_call__.ts"))
}

// Only expand the current object. A nested object is identified by an expression
// in the immutable TS snapshot, never by a pointer into a stale TS Program.
function project(checker, t, rows, origin, options = {}, stack = new Set()) {
  const { lazy = false, prefix = [], root = true, literals = false } = options
  if (options.owner?.type === t) {
    options.owner.recursive = true
    return ["self"]
  }
  const flags = t.flags
  const binary=nativeBinary(t.symbol)
  if (binary) {
    if (checker.getTypeArguments(t)[0]?.symbol?.name==="SharedArrayBuffer")
      throw Error("Kotlin binary views require an ArrayBuffer")
    return ["binary",binary]
  }
  if (options.binding) {
    if (flags & ts.TypeFlags.TypeParameter) return ["param", t.symbol.name]
    if (flags & ts.TypeFlags.NonPrimitive) return ["objectBound"]
    const keys = flags & ts.TypeFlags.Index ? t : t.isIntersection() && t.types.length===2 &&
      t.types.some(p=>p.flags & ts.TypeFlags.String) && t.types.find(p=>p.flags & ts.TypeFlags.Index)
    if (keys && keys.type.flags & ts.TypeFlags.TypeParameter) return ["keyof", keys.type.symbol.name]
  }
  if (kotlinInteger(t)) return ["Int"]
  if (literals && t.isStringLiteral()) return ["text", t.value]
  if (literals && t.isNumberLiteral()) return ["numeric", String(t.value)]
  if (literals && flags & ts.TypeFlags.BooleanLiteral) return ["bool", t.intrinsicName]
  if (flags & ts.TypeFlags.StringLike) return ["String"]
  if (flags & ts.TypeFlags.NumberLike) return ["Double"]
  if (flags & ts.TypeFlags.BooleanLike) return ["Boolean"]
  if (flags & ts.TypeFlags.Void) return ["Unit"]
  if (flags & ts.TypeFlags.Never) return ["Nothing"]
  if (flags & ts.TypeFlags.Unknown) return ["Any"]
  if (flags & ts.TypeFlags.Null) return ["null"]
  if (flags & ts.TypeFlags.Undefined) return ["undefined"]
  if (flags & ts.TypeFlags.Any) return ["dynamic"]
  const unsupported = () => { throw new Error("Cannot project " + checker.typeToString(t)) }
  if (t.isUnion()) {
    // A function returning a cleanup callback or nothing is usable through
    // a nullable function. Do not collapse unrelated void unions.
    const callbacks = t.types.filter(v => !(v.flags & ts.TypeFlags.Void))
    if (lazy && t.types.length===2 && callbacks.length===1 && callbacks[0].getCallSignatures().length===1) {
      return ["undefinable",project(checker,callbacks[0],rows,origin,options,stack)]
    }
    // getNonNullableType(T | undefined) creates T & {}. In a binding
    // the original type variable must reach the Kotlin call unchanged.
    const defined = options.binding && t.types.filter(v => !(v.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)))
    const present = defined?.length === 1 ? defined[0] : t.getNonNullableType()
    if (present !== t) {
      const hasNull = t.types.some(member => member.flags & ts.TypeFlags.Null)
      const undef = t.types.some(member => member.flags & ts.TypeFlags.Undefined)
      const kind = hasNull ? undef ? "nullish" : "nullable" : "undefinable"
      return [kind, project(checker, present, rows, origin && "(" + origin + ")!", options, stack)]
    }
    if (t.types.every(kotlinInteger)) return ["Int"]
    if (t.types.every(x => kotlinInteger(x) || x.flags & ts.TypeFlags.NumberLike)) return ["Double"]
    const widened = checker.getBaseTypeOfLiteralType(t)
    if (!widened.isUnion() || widened.flags & ts.TypeFlags.Boolean) return project(checker, widened, rows, origin, options, stack)
    if (lazy && t.types.every(v => v.flags & ts.TypeFlags.Object)) {
      return ["union", t.types.map(v => project(checker, v, rows, undefined, { lazy: true, literals: true }, stack))]
    }
    unsupported()
  }
  if (stack.size >= 12) throw new Error("Excessively deep TS result")
  const nested = new Set(stack).add(t)
  // Check the actual declaration in this Program, including re-exports.
  // Equal properties, or an identically named type in another package,
  // are not evidence that a value may use a Kotlin carrier's operations.
  const carrier = options.carrier
  if (carrier && t.symbol === carrier.symbol) {
    const field = t.getProperty(carrier.property)
    if (!field) throw Error("Missing native payload property " + carrier.property)
    const payload = checker.getTypeOfSymbol(field)
    if (carrier.writable && (readOnly(field) ||
        checker.getTypeOfSymbolAtLocation(field, writeSite) !== payload))
      throw Error("Native payload needs distinct read and write types")
    const child = origin && "(" + origin + ")[" + JSON.stringify(carrier.property) + "]"
    return ["carrier", carrier.reference, project(checker, payload, rows, child, { ...options, root: true }, nested)]
  }
  const containerKind=nativeContainer(t.symbol)
  if (["iterable","iterator","iterableIterator","asyncIterable"].includes(containerKind)) {
    const args=checker.getTypeArguments(t)
    if (!args.length || args.slice(1).some(v=>!(v.flags & ts.TypeFlags.Any))) unsupported()
    const address=origin && "__kjsItem_"+containerKind+"("+origin+")"
    const declarations=address ? [...new Set([...prefix,"declare function __kjsItem_"+containerKind+"<T>(p: "+containerNames.get(containerKind)+"<T>): T\n"])] : prefix
    return [containerKind,project(checker,args[0],rows,address,{...options,prefix:declarations,root:true},nested)]
  }
  if (containerKind==="promise" || containerKind==="promiseLike") {
    if (stack.has(t)) unsupported()
    // A checker-only address keeps nested member queries bound to the
    // resolved value, without ever scheduling an actual asynchronous call.
    const address=origin && "__kjsAwait("+origin+")"
    const declarations=address ? [...new Set([...prefix,"declare function __kjsAwait<T>(p: T): Awaited<T>\n"])] : prefix
    const inner=checker.getAwaitedType(t)
    if (!inner || inner===t) unsupported()
    try {
      return [containerKind,project(checker,inner,rows,address,{...options,prefix:declarations,root:true},nested)]
    } catch (error) {
      // Forwarding a typed loader must not force the construction of every
      // alternative in its result. Ask the checker when the value is used.
      if (!lazy || !address || root || !/^(Cannot project |Excessively deep )/.test(error.message) ||
          !(inner.isUnion() ? inner.types : [inner]).every(v => v.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) throw error
      const id = "lazy_" + projectionDigest(options, [declarations,address])
      if (!rows.has(id)) rows.set(id,{origin:address,prefix:declarations,preview:diagnosticOutline(inner)})
      return [containerKind,["deferred",id]]
    }
  }
  if (checker.isTupleType(t)) {
    const elements = checker.getTypeArguments(t)
    if (!elements.length || elements.length > 128) unsupported()
    const variants = elements.map(item => project(checker, item, rows, undefined, {}, nested))
    return ["readonlyArray", ["union", variants]]
  }
  if (checker.isArrayType(t) && !checker.isTupleType(t)) {
    return [t.symbol?.name === "ReadonlyArray" ? "readonlyArray" : "array",
      project(checker, checker.getTypeArguments(t)[0], rows, origin && "(" + origin + ")[0]", { ...options, root: false }, nested)]
  }
  const collection=nativeCollection(t.symbol)
  if (collection && !stack.has(t)) {
    const args=checker.getTypeArguments(t)
    if (args.length!==(collection.endsWith("Map")?2:1)) unsupported()
    try {
      return [collection,args.map(arg=>project(checker,arg,rows,undefined,{...options,root:false},nested))]
    } catch (error) {
      // A recursive value type may not fit in a closed Kotlin type argument.
      // Retain the checker-owned receiver below for lazy member resolution.
      if (!lazy || !origin || !/^(Cannot project |Excessively deep )/.test(error.message)) throw error
    }
  }
  const calls = t.getCallSignatures()
  let invocation
  if (calls.length === 1 && !calls[0].typeParameters?.length && !stack.has(t) &&
      !calls[0].thisParameter) {
    const rest = !!calls[0].getDeclaration()?.parameters.at(-1)?.dotDotDotToken
    const optional = calls[0].getDeclaration()?.parameters.some(p => p.questionToken || p.initializer)
    if ((rest || optional) && !lazy || rest && optional) unsupported()
    const params = calls[0].getParameters()
    const min = calls[0].minArgumentCount
    if (optional && (params.length-min>12 || params.length>32)) unsupported()
    let literals = false
    const parts = params.map((p,i) => {
      let input = checker.getTypeOfSymbol(p)
      if (rest && i === params.length-1) {
        if (!checker.isArrayType(input)) unsupported()
        input = checker.getTypeArguments(input)[0]
      }
      if (input.symbol && input.symbol === checker.resolveName("Function",undefined,ts.SymbolFlags.Type,false))
        return ["callable"]
      const members = input.isUnion() ? input.types : [input]
      if (lazy && members.length <= 128 && members.every(v => v.isStringLiteral() || v.isNumberLiteral())) {
        literals = true
        const values = members.map(v => project(checker, v, rows, undefined, {literals:true}, nested))
        return values.length===1 ? values[0] : ["union",values]
      }
      const address = origin && "__inputs((" + origin + ")!)[" + i + "]"
      return project(checker, input, rows, address, {...options,root:false}, nested)
    })
    const address = origin && "__output((" + origin + ")!)"
    const fn = [rest?"variadic":optional?"optionalFunction":"function", [...parts,
      project(checker,calls[0].getReturnType(),rows,address,{...options,root:false},nested)], min]
    if (!rest && !optional && !literals && (!lazy || !checker.getPropertiesOfType(t).length))
      return fn.slice(0,2)
    if (checker.getPropertyOfType(t,"invoke")) unsupported()
    invocation = fn
  }
  const constructor = t.getConstructSignatures().length>0
  if (!(flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) || (calls.length && !invocation)) unsupported()
  // Keep usable static members on a constructable value without claiming
  // it can be called as a function, or inventing a 'new' operation.
  if (constructor && (!lazy || !origin ||
      !checker.getPropertiesOfType(t).some(p=>p.name!=="prototype" && !p.name.startsWith("__")))) unsupported()
  if (lazy && origin && !root && !invocation) {
    const id = "lazy_" + projectionDigest(options, [prefix, origin])
    if (!rows.has(id)) rows.set(id, { origin, prefix, preview:diagnosticOutline(t) })
    return ["deferred", id]
  }
  const tuplePart = lazy && origin && t.isIntersection() && t.types.length===2 && t.types.find(x=>checker.isTupleType(x))
  if (stack.has(t)) unsupported()
  const indexes = tuplePart ? [] : checker.getIndexInfosOfType(t)
  const index = indexes[0]
  if (index && (!lazy || indexes.length !== 1 || index.keyType.flags !== ts.TypeFlags.String ||
      checker.getPropertyOfType(t,"get") || checker.getPropertyOfType(t,"set"))) unsupported()
  let properties = options.member === undefined ? checker.getPropertiesOfType(t)
    : [checker.getPropertyOfType(t, options.member)].filter(Boolean)
  if (tuplePart) {
    properties = properties.filter(p=>!checker.getPropertyOfType(tuplePart,p.name) && !/^\d+$/.test(p.name))
    if (!properties.some(p=>!p.name.startsWith("__@"))) unsupported()
  }
  const outline = lazy && origin && properties.length > 128
  if (properties.length > (outline ? 4096 : 256)) unsupported()
  const fields = []
  let needsOrigin = !!tuplePart || constructor
  if (index && options.member === undefined) {
    const child = origin && "(" + origin + ")[__input<string>()]!"
    const item = project(checker,index.type,rows,child,{...options,root:false},nested)
    const read = !options.unchecked || ["dynamic","Any","undefined","undefinable","nullish"].includes(item[0]) ? item :
      item[0] === "nullable" ? ["nullish",item[1]] : ["undefinable",item]
    fields.push(["get",["operator",["function",[["String"],read]]]])
    if (!index.isReadonly) fields.push(["set",["operator",["function",[["String"],item,["Unit"]]]]])
    needsOrigin = true
  }
  if (invocation && options.member === undefined) {
    fields.push(["invoke",["operator",invocation]])
    needsOrigin = true
  }
  const owner = { type: t, recursive: false }
  for (const prop of properties) {
    const name = prop.getName()
    if (name.startsWith("__@") || prop.declarations?.some(d =>
      ts.getCombinedModifierFlags(d) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected))) {
      needsOrigin = true
      continue
    }
    if (!identifier.test(name)) throw new Error("Cannot project non-identifier property: " + name)
    if (outline) {
      // Don't ask getTypeOfSymbol for hundreds of instantiated members just
      // to populate completion. Syntax hints are never used for type checks.
      const decl = prop.declarations?.[0]
      const hint = decl && ts.isPropertySignature(decl) ? decl.type?.getText().slice(0, 42) : undefined
      fields.push([name, prop.flags & ts.SymbolFlags.Method ? ["method", -1] : ["pending", hint ?? "TS"]])
      needsOrigin = true
      continue
    }
    const field = checker.getTypeOfSymbol(prop)
    const calls = field.getCallSignatures()
    const callableValue = calls.length === 1 && !(prop.flags & ts.SymbolFlags.Method) &&
      !calls[0].typeParameters?.length && !calls[0].getDeclaration()?.parameters.some(p => p.dotDotDotToken || p.questionToken)
    if (calls.length && !callableValue) {
      const arities = calls.map(sig => sig.getParameters().length)
      const flexible = new Set(arities).size !== 1 || calls.some(sig =>
        sig.getDeclaration()?.parameters.some(p => p.dotDotDotToken || p.questionToken || p.initializer))
      // Function.toString(): string already has the exact Kotlin Any
      // signature. A second external declaration with a dynamic result would
      // hide Any.toString during KLIB materialization.
      if (name === "toString" && calls.length === 1 && arities[0] === 0 &&
          calls[0].getReturnType().flags === ts.TypeFlags.String &&
          t.symbol && t.symbol === checker.resolveName("Function",undefined,ts.SymbolFlags.Type,false)) {
        needsOrigin = true
        continue
      }
      fields.push([name, ["method", flexible ? -1 : arities[0]]])
      needsOrigin = true
    } else {
      const child = origin && `(${origin})[${JSON.stringify(name)}]`
      const optional = !!(prop.flags & ts.SymbolFlags.Optional)
      const declared = optional && options.exactOptional ? checker.getTypeOfSymbolAtLocation(prop, writeSite) : field
      let member
      try { member = project(checker, declared, rows, child, { ...options, root: false, owner }, nested) }
      catch (error) {
        if (!origin || !lazy || options.member !== undefined || !error.message.startsWith("Cannot project ")) throw error
        // One valid but unrepresentable sibling must not hide a usable field.
        // A diagnostic belongs to the access that actually requests this type.
        fields.push([name, ["pending", checker.typeToString(declared).slice(0, 42)]])
        needsOrigin = true
        continue
      }
      // A missing key contributes undefined to reads, not null to its setter.
      if (optional && !options.exactOptional && member[0] === "undefinable") member = member[1]
      if (optional && !options.exactOptional && member[0] === "nullish") member = ["nullable", member[1]]
      const readonly = readOnly(prop) || (stack.size === 0 && carrier?.readonlyKeys)
      const access = optional ? [readonly ? "val?" : "var?", member] : readonly ? member : ["var", member]
      if (!readonly && prop.declarations?.some(ts.isSetAccessorDeclaration)) {
        needsOrigin = true
        const write = checker.getTypeOfSymbolAtLocation(prop, writeSite)
        if (write !== field) {
          const accepts = write.isUnion() ? ["union", write.types.map(t => project(checker, t, rows, undefined))] :
            project(checker, write, rows, undefined)
          access.push(accepts)
        }
      }
      fields.push([name, access])
    }
  }
  if (owner.recursive || options.fixed && root && fields.some(([,p]) =>
    p[0] === "deferred" || p[1]?.[0] === "deferred")) needsOrigin = true
  if (needsOrigin && !origin) unsupported()
  fields.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  const witness = needsOrigin ? origin : undefined
  const id = "row_" + projectionDigest(options, [fields, witness, witness && prefix])
  rows.set(id, { fields, origin: witness, prefix })
  return ["object", id, fields]
}

// Plugin contracts are portable. Do not allocate a lazy handle into the
// short-lived Program used to inspect the source module.
// A single input can be checked after Kotlin overload resolution. Retain
// the domain here, without claiming a common type for a callback's result.
export function bindingInput(checker,type) {
  if (!type.isUnion()) return
  const nonNull=type.types.filter(t=>!(t.flags & (ts.TypeFlags.Null|ts.TypeFlags.Undefined)))
  if (nonNull.length<2) return
  if (nonNull.every(t=>checker.isArrayType(t) && t.symbol.name==="ReadonlyArray")) {
    const array=node("readonlyArray","",node("unknown"))
    return nonNull.length===type.types.length?array:
      node("union","",array,...type.types.filter(t=>!nonNull.includes(t)).map(t=>node(t.flags & ts.TypeFlags.Null?"null":"undefined")))
  }
  const members=[]
  for(const t of type.types) {
    if (t.isStringLiteral()) members.push(node("text",t.value))
    else if (t.isNumberLiteral()) members.push(node("numeric",t.value))
    else if (t.flags & ts.TypeFlags.BooleanLiteral) members.push(node("bool",t.intrinsicName))
    else if (t.flags & ts.TypeFlags.String) members.push(node("string"))
    else if (t.flags & ts.TypeFlags.Number) members.push(node("number"))
    else if (t.flags & ts.TypeFlags.Boolean) members.push(node("boolean"))
    else if (t.flags & ts.TypeFlags.Null) members.push(node("null"))
    else if (t.flags & ts.TypeFlags.Undefined) members.push(node("undefined"))
    else return
  }
  if (members.filter(t=>t[0]==="bool").length===2) {
    const compact=members.filter(t=>t[0]!=="bool")
    compact.push(node("boolean"))
    return compact.length===1?compact[0]:node("union","",...compact)
  }
  return node("union","",...members)
}

export function bindingType(checker, type) {
  // Preserve finite scalar domains on the invocation contract. Their
  // underlying Kotlin parameter is selected separately at the call site.
  const members=type.isUnion()?type.types:[type]
  const present=members.filter(t=>!(t.flags & (ts.TypeFlags.Null|ts.TypeFlags.Undefined)))
  if (present.length && (present.every(t=>t.isStringLiteral()) || present.every(t=>t.isNumberLiteral()))) {
    const literals=members.map(t=>t.isStringLiteral()?node("text",t.value):t.isNumberLiteral()?node("numeric",t.value):
      node(t.flags & ts.TypeFlags.Null?"null":"undefined"))
    return literals.length===1?literals[0]:node("union","",...literals)
  }
  const rows = new Map()
  return projected(project(checker,type,rows,undefined,{binding:true}),rows)
}

function describe([kind, value, fields]) {
  if (kind === "object") return "{ " + fields.map(([n, t]) =>
    (t[0].startsWith("var") ? "" : "readonly ") + JSON.stringify(n) + (t[0].endsWith("?") ? "?" : "") +
    ": " + describe(t)).join("; ") + " }"
  if (["var", "var?", "val?"].includes(kind)) return describe(value)
  if (kind === "nullable") return "(" + describe(value) + " | null)"
  if (kind === "undefinable" || kind === "nullish") return "(" + describe(value) + (kind === "nullish" ? " | null" : "") + " | undefined)"
  if (kind === "array" || kind === "readonlyArray") return (kind === "array" ? "Array<" : "ReadonlyArray<") + describe(value) + ">"
  if (collectionNames.has(kind)) return collectionNames.get(kind)+"<"+value.map(describe).join(", ")+">"
  if (containerNames.has(kind)) return containerNames.get(kind)+"<"+describe(value)+">"
  if (kind === "union") return "(" + value.map(describe).join(" | ") + ")"
  if (kind === "function") return "((" + value.slice(0,-1).map((t,i) => "p"+i+": "+describe(t)).join(", ") + ") => " + describe(value.at(-1)) + ")"
  const known = { String: "string", Boolean: "boolean", Double: "number", Int: "__KjsInt.General", Unit: "void",
    null: "null", undefined: "undefined", Nothing: "never", Any: "unknown", dynamic: "any" }[kind]
  if (!known) throw new Error("Missing TS type for " + kind)
  return known
}

// Only accept a single ambient call signature, never a body, extra declaration
// or statement. It is checked in the same no-emit program as ordinary TS calls.
export function signatureDeclaration(signature, name="__signature") {
  if (typeof signature !== "string" || !signature.trim() || signature.length > 16384) {
    throw new Error("@JsSignature expects a nonempty TS call signature (max 16 KiB)")
  }
  if (!/^__signature(?:_[a-f0-9]+)?$/.test(name)) throw Error("Invalid @JsSignature name")
  // Reference a single named npm export without turning annotation text into
  // executable code. The checker sees the installed declaration and overloads.
  if (signature.trimStart().startsWith("typeof")) {
    const ref=/^typeof\s+import\(\s*(["'])((?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*(?:\/[\w~-][\w.~-]*)*)\1\s*\)\.([a-zA-Z_$][\w$]*)$/.exec(signature.trim())
    if (!ref) throw Error("Invalid @JsSignature, expected typeof import('package').exportName")
    return "declare const "+name+": typeof import("+JSON.stringify(ref[2])+")."+ref[3]+";\n"
  }
  // One Kotlin implementation may dispatch by shape. Require a TS type
  // literal containing only call signatures, then validate each separately.
  if (signature.trimStart().startsWith("{")) {
    const src=ts.createSourceFile("overload.d.ts","type Calls = "+signature,ts.ScriptTarget.Latest,true)
    const type=src.statements[0]?.type
    if (src.parseDiagnostics.length || src.statements.length!==1 || !type || !ts.isTypeLiteralNode(type) ||
        !type.members.length || type.members.length>64 || !type.members.every(ts.isCallSignatureDeclaration))
      throw Error("Invalid @JsSignature overload set")
    return type.members.map(m=>signatureDeclaration(m.getText(src).replace(/[,;]$/,""),name)).join("")
  }
  const code = "declare function "+name+signature.trim()
  const file = ts.createSourceFile("contract.d.ts", code, ts.ScriptTarget.Latest, true)
  const [decl] = file.statements
  if (file.parseDiagnostics.length || file.statements.length !== 1 || !decl || !ts.isFunctionDeclaration(decl) ||
      decl.name?.text !== name || !decl.type || decl.body) {
    throw new Error("Invalid @JsSignature, expected <T>(value: T): T")
  }
  return code + "\n"
}

// Only validated literal values and a small structural type vocabulary can
// enter the probe. Neither argument text nor type names are executable input.
function buildCall(name, args, rows, signature, typeArgs = [], receiver, action) {
  if (!Array.isArray(args) || typeof name !== "string") throw new Error("Invalid function or arguments")
  const parts = name.split(".")
  if (!parts.every(p => identifier.test(p)) || parts.length > 2) throw new Error("Invalid export")
  let target = "api"
  const imports = new Set()
  function expressionFor(row) {
    for (const statement of row?.prefix ?? []) imports.add(statement)
    return row?.origin
  }
  function parameters(value) {
    return value.params.map((p,i)=>{
      const type = argumentType(p)
      if (value.rest && i === value.params.length-1) return "...p"+i+": ("+type+")[]"
      return "p"+i+(i>=value.min?"?":"")+": "+type
    }).join(", ")
  }
  if (parts.length === 2 && rows.has(parts[0])) {
    const origin = expressionFor(rows.get(parts.shift()))
    if (!origin) throw new Error("No callable receiver")
    target = "(" + origin + ")"
    if (action==="construct" || action==="call") {
      if (!["invoke","newInstance"].includes(parts[0])) throw new Error("Invalid JS invocation")
      parts.shift()
      if (action==="construct") target="new "+target
    }
  }
  for (const key of parts) target += "[" + JSON.stringify(key) + "]"
  if (signature !== undefined) {
    target = "__signature_" + digest(signature)
    imports.add(signatureDeclaration(signature,target))
  }

  function argumentType(value) {
    if (value === null || ["string", "number", "boolean"].includes(typeof value)) return JSON.stringify(value)
    const { type } = value
    const row = rows.get(type)
    let text
    if (type === "binary") {
      if (!binaryNames.has(value.name)) throw Error("Invalid binary platform type")
      text = value.name==="ArrayBuffer" ? value.name : value.name+"<ArrayBuffer>"
    } else if (type === "externalType") {
      if (!identifier.test(value.name) || !/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*(?:\/[\w~-][\w.~-]*)*$/.test(value.module))
        throw Error("Invalid external type reference")
      text = "import("+JSON.stringify(value.module)+")."+value.name
      if(value.arguments.length) text += "<"+value.arguments.map(argumentType).join(", ")+">"
    }
    else if (type === "array" || type === "readonlyArray") text = (type === "array" ? "Array<" : "ReadonlyArray<") + argumentType(value.item) + ">"
    else if (collectionNames.has(type)) text=collectionNames.get(type)+"<"+value.arguments.map(argumentType).join(", ")+">"
    else if (containerNames.has(type)) text=containerNames.get(type)+"<"+argumentType(value.item)+">"
    else if (type === "function") {
      text = "(("+parameters(value)+") => "+argumentType(value.result)+")"
    } else if (type === "slot") {
      const { path, pos, arity, source }=value
      const names=path.split(".")
      if (names.length>2 || !names.every(p=>identifier.test(p)) ||
          !Number.isInteger(arity) || arity<1 || arity>16 || !Number.isInteger(pos) || pos<0 || pos>=arity ||
          !/^(?:row|Shape)_[0-9a-f]{24}$/.test(source) || !rows.get(source)?.origin)
        throw new Error("Invalid declaration slot")
      const params=Array.from({length:arity},(_,i)=>"infer P"+i)
      text="("+argumentType({type:source})+" extends api."+names.join(".")+"<"+params.join(", ")+"> ? P"+pos+" : never)"
    } else if (type === "exportValue") {
      const path = value.path.split(".")
      if (path.length>2 || !path.every(p=>identifier.test(p))) throw new Error("Invalid TS value declaration")
      text = "typeof api."+path.join(".")
      if (value.containers) for (const kind of value.containers.split("."))
        text=kind==="nullable" ? "NonNullable<"+text+">" : "("+text+")[number]"
    } else if (type === "application") {
      const result = value.path.startsWith("return:")
      const path = (result ? value.path.slice(7) : value.path).split(".")
      if (path.length > 2 || !path.every(p=>identifier.test(p))) throw new Error("Invalid TS type declaration")
      const params = value.arguments.map(argumentType)
      text = "api." + path.join(".") + (params.length ? "<" + params.join(", ") + ">" : "")
      if (result) text = "ReturnType<typeof " + text + ">"
      if (value.frozen) text = "Readonly<" + text + ">"
    } else if (type === "union") {
      text = "(" + value.variants.map(argumentType).join(" | ") + ")"
    } else if (type === "record") {
      const setter = value.fields.find(([a,k])=>a==="operator"&&k==="set")
      text = "{ " + value.fields.map(([access, key, t]) => {
        if (access==="operator") {
          if (key==="set") return ""
          if (key==="get") return (setter?"":"readonly ")+"[key: string]: "+argumentType(setter?setter[2].params[1]:t.result)
          if (key==="invoke") return "("+parameters(t)+"): "+argumentType(t.result)
          throw new Error("Invalid JS operator")
        }
        return (access.startsWith("val") ? "readonly " : "") + JSON.stringify(key) + (access.endsWith("?") ? "?" : "") +
          ": " + argumentType(t)
      }).filter(Boolean).join("; ") + " }"
    } else if (row?.origin) {
      const origin = expressionFor(row)
      imports.add("const __type_" + type + " = (" + origin + ")\n")
      text = "typeof __type_" + type
    } else if (row) text = describe(["object", type, row.fields])
    else if (type === "int") {
      text = "__KjsInt.General"
      if (value.literal && /^-?\d+$/.test(value.literal)) {
        const member = "Literal_" + value.literal.replace("-", "N")
        text = "__KjsInt." + member
        imports.add("declare enum __KjsInt { " + member + " = " + value.literal + " }\n")
      }
    }
    else if (["string", "number", "boolean", "void", "unknown", "undefined", "never", "any", "symbol", "bigint"].includes(type)) text = type
    else if (type === "dynamic") text = "any"
    else if (type === "callable") text = "Function"
    else throw new Error("Unsupported Kotlin argument type: " + type)
    return text + (value.nullable ? " | null" : "") + (value.undefinable ? " | undefined" : "")
  }
  const pending = []
  function argument(value, i) {
    if (value === null || ["string", "number", "boolean"].includes(typeof value)) return JSON.stringify(value)
    if (Array.isArray(value)) return "[" + value.map(argument).join(", ") + "]"
    if (value.type === "pair") {
      // Only the pair is a const tuple. A Kotlin arrayOf in its value slot
      // is still a mutable JS array. Don't const-assert its elements as well.
      const right = argument(value.right)
      return "[" + argument(value.left) + ", " + (Array.isArray(value.right) ? "(" + right + ").slice()" : right) + "] as const"
    }
    if (value.type === "lambda") {
      pending.push([i, value.arity])
      return "() => { throw 0 }"
    }
    const origin = expressionFor(rows.get(value.type))
    if (origin && !value.nullable) return "(" + origin + ")"
    return "__input<" + argumentType(value) + ">()"
  }
  const generics = typeArgs.length ? "<" + typeArgs.map(argumentType).join(", ") + ">" : ""
  const expr = receiver ? "__input<" + argumentType(receiver) + ">()" :
    target + generics + "(" + args.map(argument).join(", ") + ")"
  if (expr.length > 65536) throw new Error("Excessively large TypeScript call")
  const prefix = [...imports]
  const code = prelude + prefix.join("") + "const result = " + expr
  if (code.length > 262144) throw new Error("Excessively large TS reference graph")
  return { code, expr, pending, prefix }
}

// A throwing placeholder lets TS solve the input side of the callback without
// supplying a return type. K2 will infer that type from the real lambda body.
function contexts(checker, expression, pending, rows) {
  return ["context", pending.map(([i, arity]) => {
    const argument = expression.arguments[i]
    const context = checker.getContextualType(argument)
    const signatures = context && checker.getNonNullableType(context).getCallSignatures()
    if (signatures?.length !== 1) throw new Error("Expected one contextual callback signature")
    const params = signatures[0].getParameters()
    const count = arity === -1 ? Math.min(1, signatures[0].minArgumentCount) : arity ?? params.length
    if (count > params.length) throw new Error("Too many callback parameters")
    return [i, params.slice(0, count).map(p =>
      project(checker, checker.getTypeOfSymbolAtLocation(p, argument), rows))]
  })]
}

export function createInference(header, base = join(process.cwd(), ".kjs-in-memory"), context, store = new ScriptSnapshots()) {
  if (!ts.version.startsWith("6.")) throw new Error("Requires TypeScript 6")
  const scripts = store.open(base,context,header)
  const {api,probe} = scripts
  const rows = new Map()
  const exactOptional = !!context?.options?.exactOptionalPropertyTypes
  const unchecked = !!context?.options?.noUncheckedIndexedAccess
  const projectionModule = context?.projectionModule
  const directoryExists = dir => normalize(dir)===normalize(base) || ts.sys.directoryExists(dir)
  const service = ts.createLanguageService({
    ...kotlinResolution(context,api,context?.options,{
      ...ts.sys,
      fileExists:file=>scripts.fileExists(file),
      readFile:file=>scripts.readFile(file),
      directoryExists
    }),
    // The virtual .d.ts is the contract we are checking. skipLibCheck must
    // never suppress a missing platform global in this file.
    getCompilationSettings: () => context?.options ? { ...context.options, noEmit: true, skipLibCheck: false,
      noUnusedLocals: false, noUnusedParameters: false } : options,
    getScriptFileNames: () => [api, probe, ...(context?.roots ?? [])],
    getScriptVersion: file=>scripts.getScriptVersion(file),
    getScriptSnapshot: file=>scripts.getScriptSnapshot(file),
    fileExists: file=>scripts.fileExists(file),
    directoryExists,
    readFile: file=>scripts.readFile(file),
    getCurrentDirectory: () => base,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
  })
  function dispose() {
    try { service.dispose() } finally { scripts.dispose() }
  }
  try {
    const errors = [...service.getSyntacticDiagnostics(api), ...service.getSemanticDiagnostics(api)]
    if (errors.length) throw new Error(errors.map(message).join("\n"))
  } catch (error) { dispose(); throw error }

  function plan() {
    const program = service.getProgram()
    function fixed(checker, name, type, policy) {
      if (type.flags & ts.TypeFlags.TypeParameter) return
      const access = name.split(".").map(k => "[" + JSON.stringify(k) + "]").join("")
      // The zero-argument overload may not be the last declaration. This
      // expression is a checker-only address, never emitted or executed.
      const origin = policy === "zero" || policy === "defaults" ?
        "api" + access + "()" : "__input<ReturnType<(typeof api)" + access + ">>()"
      try {
        const result = project(checker, type, rows, origin, { lazy: true, exactOptional, unchecked, projectionModule, fixed: true })
        const inner = checker.getNonNullableType(type)
        // Never replace a discriminated union with a widened fixed view.
        if (inner.isUnion() || checker.isArrayType(inner) && checker.getTypeArguments(inner)[0]?.isUnion()) return
        return node("fixed", policy, projected(result, rows))
      } catch (e) {
        // Keep deterministic projection errors separate from malformed data,
        // transport errors and inference misses. The JVM still checks inputs.
        if (e.message.startsWith("Cannot project")) {
          if (!policy) return node("projectionError", e.message.slice(0,512))
        } else if (!e.message.startsWith("Excessively deep")) throw e
      }
    }
    const plan = declarationPlan(program, program.getSourceFile(api), { npm: context?.npm, fixed, aliases:context?.aliases, apiSymbols:context?.apiSymbols,owner:context?.owner ?? projectionModule })
    // A single parameterless signature with defaults on every type parameter
    // has a closed implicit instantiation. Resolve those together in one
    // virtual TS file. No function runs and no Kotlin arguments are involved.
    const defaults = plan.slice(3).filter(b => {
      const s = b[2]
      return b.length === 3 && s[0] === "signature" && s[2].length > 2 && s[3].length === 2 &&
        s[2].slice(2).every(p => p[3][0] !== "missing") && !s[5]
    }).slice(0,64)
    if (defaults.length) {
      scripts.change(prelude + defaults.map(([,name],i) =>
        "const __closed" + i + " = api" + name.split(".").map(k=>"["+JSON.stringify(k)+"]").join("") + "()").join("\n"))
      const resolved = service.getProgram(), src = resolved.getSourceFile(probe)
      const checker = resolved.getTypeChecker()
      const errors = resolved.getSemanticDiagnostics(src)
      src.statements.slice(-defaults.length).forEach((s,i)=>{
        if (!ts.isVariableStatement(s) || errors.some(d=>d.start>=s.pos && d.start<s.end)) return
        const type = checker.getTypeAtLocation(s.declarationList.declarations[0].initializer)
        const item = fixed(checker, defaults[i][1], type, "defaults")
        if (item) defaults[i][2].push(item)
      })
    }
    return plan
  }
  const contracts = new Map()
  function contractPlan(contract) {
    if (contracts.has(contract)) return contracts.get(contract)
    let input
    try { input = "export {}\n" + signatureDeclaration(contract) }
    catch (error) { return node("invalid", error.message) }
    scripts.change(input)
    const program = service.getProgram()
    const file = program.getSourceFile(probe)
    const error = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)][0]
    const result = error ? node("invalid", message(error)) : declarationPlan(program, file, { contract: true })
    if (contracts.size >= 256) contracts.delete(contracts.keys().next().value)
    contracts.set(contract, result)
    return result
  }

  const cache = new Map()
  function infer(name, args, contract, typeArgs, lazy = false, target, action, resultCarrier) {
    if (target) register(name.split(".")[0],target)
    const { code: call, expr, pending, prefix } = buildCall(name, args, rows, contract, typeArgs,undefined,action)
    const key = JSON.stringify([call, pending, lazy, resultCarrier])
    if (cache.has(key)) return cache.get(key)
    let header = ""
    const reference = resultCarrier?.reference
    if (reference) {
      const [kind, name, module, origin] = reference
      if (kind !== "externalType" || !identifier.test(name) || module?.[0] !== "module" ||
          !/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*(?:\/[\w~-][\w.~-]*)*$/.test(module[1]) ||
          origin?.[0] !== "origin" || origin[2]?.[0] !== "v1" || !identifier.test(origin[2][1]))
        throw Error("Invalid native result carrier")
      header = "import type { " + name + " as __kjsResult } from " + JSON.stringify(module[1]) + ";\n"
    }
    scripts.change(header + call)
    const program = service.getProgram()
    const file = program.getSourceFile(probe)
    const expression = file.statements.at(-1).declarationList.declarations[0].initializer
    const checker = program.getTypeChecker()
    const signature = checker.getResolvedSignature(expression)
    const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]
    const error = diagnostics[0]
    let response
    if (error) {
      const contains = arg => arg.getStart() <= error.start && error.start < arg.end
      const index = expression.arguments.findIndex(contains)
      let path = String(index), node = expression.arguments[index]
      while (node && ts.isArrayLiteralExpression(node)) {
        const i = node.elements.findIndex(contains)
        if (i === -1) break
        path += "." + i
        node = node.elements[i]
      }
      response = { error: message(error), path, index }
    } else {
      try {
        if (!signature) throw new Error("No applicable TypeScript signature")
        // Do not introduce a Kotlin expected type into contextual inference.
        const type = checker.getTypeAtLocation(expression)
        let carrier
        if (reference) {
          const local = file.statements[0].importClause.namedBindings.elements[0].name
          const symbol = checker.getAliasedSymbol(checker.getSymbolAtLocation(local))
          if (!symbol?.declarations?.length) throw Error("Missing native result declaration")
          const [, property, access] = reference[3][2]
          carrier = { symbol, property, writable: access[0] === "var", reference, readonlyKeys: resultCarrier.readonlyKeys }
        }
        // Re-use a Kotlin handle only when TS returns this precise generic
        // application. Structural assignability alone cannot prove identity.
        const sameInput = args.findIndex((arg,i)=>{
          if (!arg || type.flags & ts.TypeFlags.Any) return false
          if (arg.type==="externalType") return type === checker.getTypeAtLocation(expression.arguments[i])
          if ((arg.type==="array"||arg.type==="readonlyArray") && arg.item?.type==="externalType") {
            const source=checker.getTypeAtLocation(expression.arguments[i])
            // A proxy can add a marker to the array while leaving the exact
            // indexed carrier intact. A change to its element forbids reuse.
            const item=checker.getIndexTypeOfType(source,ts.IndexKind.Number)
            return !!item && !(item.flags & ts.TypeFlags.Any) && checker.isTypeAssignableTo(type,source)
              && checker.getIndexTypeOfType(type,ts.IndexKind.Number)===item
          }
          return false
        })
        response = !carrier && sameInput>=0 ? {sameInput} : { type: pending.length ? contexts(checker, expression, pending, rows) :
          project(checker, type, rows, expr, { lazy, prefix, exactOptional, unchecked, projectionModule, carrier }),
          signature: checker.signatureToString(signature) }
      } catch (e) {
        response = { error: e.message, index: -1 }
      }
    }
    if (cache.size >= 512) cache.delete(cache.keys().next().value)
    cache.set(key, response)
    return response
  }
  function register(id,target) {
    if (target && !rows.has(id)) {
      if (!["application","exportValue"].includes(target.type) || !/^(?:row|Shape)_[0-9a-f]{24}$/.test(id)) throw new Error("Invalid local receiver")
      const {expr,prefix} = buildCall("__input", [], rows, undefined, [], target)
      rows.set(id, { origin:expr, prefix, local:true })
    }
  }
  function expand(id, member, target) {
    register(id,target)
    const row = rows.get(id)
    if (!row?.origin) throw new Error("Unknown deferred TS reference " + id)
    if (member !== undefined) {
      // FIR may defer a field after the last Kotlin projection step (for
      // example, a union of a record and an array). Accept only known keys.
      if (!row.local && !row.fields?.some(([key]) => key === member)) throw new Error("Invalid TS member " + member)
      if (row.details?.has(member)) return row.details.get(member)
    }
    if (!row.fields || member !== undefined) {
      scripts.change(prelude + row.prefix.join("") + "const result = " + row.origin)
      const program = service.getProgram()
      const file = program.getSourceFile(probe)
      const expression = file.statements.at(-1).declarationList.declarations[0].initializer
      const checker = program.getTypeChecker()
      const error = program.getSemanticDiagnostics(file)[0]
      if (error) throw new Error(message(error))
      const result = project(checker, checker.getTypeAtLocation(expression), rows, row.origin,
        { lazy: true, prefix: row.prefix, exactOptional, unchecked, projectionModule, member })
      if (result[0] !== "object") throw new Error("Expected deferred object")
      if (member !== undefined) {
        const detail = ["object", id, result[2]]
        row.details ??= new Map()
        row.details.set(member, detail)
        return detail
      }
      row.fields = result[2]
    }
    return ["object", id, row.fields]
  }
  return { infer, rows, plan, contractPlan, expand, scripts, dispose }
}
