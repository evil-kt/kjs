import ts from "typescript"
import { signatureDeclaration } from "./infer.mjs"
import { binaryNames, containerNames, collectionNames } from "./type-ir.mjs"

// KLIB slots and rows are the serialized form of TsType. Only the reachable
// graph of the current public signature contributes to the declaration file.
function renderer(indices, reserved) {
  // An invoke capability is a Kotlin DSL, not a JavaScript call signature.
  const applications = new Map()
  const definitions = new Map(indices.flatMap(index=>(index.catalog?.tree ?? index.catalog ?? []).slice(2).map(d=>[d[1],d])))
  const rows = new Map(indices.flatMap(index => index.types.map(({ tree }) => {
    const raw = tree[2]
    const app = tree.slice(3).find(t=>t[0]==="application")
    if (app) applications.set(tree[1],app)
    const type = tree[3]?.[0]==="invoke" ? (raw.length===2 ? ["unknown",""] : raw) : app ? raw : tree[3] ?? raw
    return [tree[1],type]
  })))
  const seen = new Map(), aliases = [], brands = new Map()
  function nominal(type, markers) {
    for(const [kind,id] of markers) if (kind==="brand") {
      if(!brands.has(id)) {
        let name="__kjsBrand"+brands.size
        while(reserved.has(name)) name+="_"
        brands.set(id,name)
        reserved.add(name)
        aliases.push("declare const "+name+": unique symbol;")
      }
      type+=" & { readonly ["+brands.get(id)+"]: never }"
    }
    return type
  }
  const identifier = /^[A-Za-z_$][\w$]*$/
  const title = key => key[0].toUpperCase() + key.slice(1)
  function publicType(meta,args,hint) {
    const module = meta?.[2]?.[1]
    if (!module || !identifier.test(meta[1])) return
    const name = "import("+JSON.stringify(module)+")."+meta[1]
    if (meta[0]==="value") {
      let text="typeof "+name
      const containers=meta.find(t=>t[0]==="containers")
      if (containers) for (const kind of containers[1].split("."))
        text=kind==="nullable" ? "NonNullable<"+text+">" : "("+text+")[number]"
      return text
    }
    return name + (args.length ? "<"+args.map(t=>render(t,hint+"Arg")).join(", ")+">" : "")
  }
  function shape(id, hint) {
    const old = seen.get(id)
    if (old) {
      if (old.body) return old.body
      // Cyclic types need a private declaration. No module-local ID appears
      // in the public signature, even when a cycle crosses a KLIB boundary.
      if (!old.alias) {
        let name = old.hint
        for (let n = 2; reserved.has(name); n++) name = old.hint + n
        reserved.add(name)
        old.alias = name
      }
      return old.alias
    }
    const row = rows.get(id)
    if (!row) throw Error("Missing TypeScript export row for " + hint)
    const app = applications.get(id)
    const label = app?.[2]?.[1]
    const item = { hint: label && label!=="default" && identifier.test(label) ? label : title(hint) }
    seen.set(id, item)
    const external = app && publicType(app[2],app[3].slice(2),hint)
    const body = external ?? nominal(render(row,hint),app?.slice(4) ?? [])
    if (!external && (body.length > 512 || app) && !item.alias) shape(id, hint)
    if (item.alias) aliases.push("type " + item.alias + " = " + body + ";")
    return item.body = item.alias ?? body
  }
  function fn([, mode, ...types], hint, callable = false, checks = []) {
    const result = types.pop()
    for (const [kind, position, literal] of checks) if (kind === "literal") types[Number(position)] = literal
    const args = types.map((t, i) => {
      const value = render(t, hint + "Arg" + i)
      if (mode === "rest" && i === types.length - 1) return "...arg" + i + ": Array<" + value + ">"
      return "arg" + i + (mode && i >= Number(mode) ? "?" : "") + ": " + value
    })
    return "(" + args.join(", ") + ")" + (callable ? ": " : " => ") + render(result, hint + "Return")
  }
  function record(fields, hint) {
    const parts = []
    for (const [mode, key, child, ...extra] of fields) {
      const name = identifier.test(key) ? key : JSON.stringify(key)
      const nested = hint + (identifier.test(key) ? title(key) : "Field")
      if (mode === "operation") {
        const op = child[1]
        if (extra.some(s=>s[0]!=="signature")) {
          if (op==="method") parts.push("readonly "+name+": unknown")
          continue
        }
        for (const [, ,generics,params,result] of extra) {
          const typeParameters = generics.slice(2).map(([,param,bound,init])=>{
            if (!identifier.test(param)) throw Error("Invalid type parameter in "+nested)
            return param+(bound[0]==="missing"?"":" extends "+render(bound,nested))+
              (init[0]==="missing"?"":" = "+render(init,nested))
          })
          const prefix = op==="construct"?"new ":op==="call"?"":name
          const args = params.slice(2).map(([kind,,value],i)=>(kind==="rest"?"...":"")+"arg"+i+
            (kind==="optional"?"?":"")+": "+render(value,nested))
          parts.push(prefix+(typeParameters.length?"<"+typeParameters.join(", ")+">":"")+
            "("+args.join(", ")+"): "+render(result,nested+"Result"))
        }
        continue
      }
      if (mode === "operator") {
        if (key === "invoke") parts.push(fn(child, nested, true, extra))
        else if (key === "get") {
          const writable = fields.some(f => f[0] === "operator" && f[1] === "set")
          parts.push((writable ? "" : "readonly ") + "[key: string]: " + render(child.at(-1), nested))
        } else if (key !== "set") throw Error("Unsupported operator on " + hint)
        continue
      }
      if (mode==="pending" && extra[0]?.[0]==="localField") {
        // The stored member is a closed, substituted type expression.
        // Keep missing remote members opaque, without losing local siblings.
        const prop=extra[0][2]
        if (prop && prop[1]===key && /^(var|val)\??$/.test(prop[0])) {
          try {
            const body=record([prop],hint)
            parts.push(body.slice(2,-2))
            continue
          } catch (error) {
            if (!error.message.startsWith("Cannot emit ")) throw error
          }
        }
      }
      if (mode === "pending" || mode === "remoteMethod") {
        parts.push("readonly " + name + ": unknown")
        continue
      }
      if (!/^(var|val)\??$/.test(mode)) throw Error("Unsupported member " + hint + "." + key)
      const read = render(child, nested)
      if (extra.length && !mode.endsWith("?")) {
        parts.push("get " + name + "(): " + read, "set " + name + "(value: " + render(extra[0], nested + "Input") + ")")
      } else {
        const readonly = mode.startsWith("val") || extra.length
        parts.push((readonly ? "readonly " : "") + name + (mode.endsWith("?") ? "?" : "") + ": " + read)
      }
    }
    return "{ " + parts.join("; ") + " }"
  }
  function render([kind, text, ...parts], hint) {
    const child = t => render(t, hint + "Item")
    if (containerNames.has(kind)) return containerNames.get(kind)+"<"+child(parts[0])+">"
    if (collectionNames.has(kind)) return collectionNames.get(kind)+"<"+parts.map(child).join(", ")+">"
    switch (kind) {
      case "shape": return shape(text, hint)
      case "param":
        if (!identifier.test(text)) throw Error("Invalid type parameter in "+hint)
        return text
      case "binary":
        if (!binaryNames.has(text)) throw Error("Invalid binary platform type")
        return text === "ArrayBuffer" ? text : text+"<ArrayBuffer>"
      case "externalType": {
        const [module,origin,...args]=parts
        if(module?.[0]!=="module" || origin?.[0]!=="origin" || origin[2]?.[0]!=="v1" ||
           !identifier.test(text) || !/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*(?:\/[\w~-][\w.~-]*)*$/.test(module[1]))
          throw Error("Invalid @JsType mapping in "+hint)
        const native=publicType(["type",text,module],args,hint)
        // Only a declared payload can imply a read-only facade. Other
        // interfaces preserve the mutability in the original npm type.
        return origin[2][1] && origin[2][2]?.[0]==="val" ? "Readonly<"+native+">" : native
      }
      case "instance": return child(parts[0])
      case "tagged": return nominal(child(parts[0]),parts.slice(1))
      case "keys": return "keyof "+child(parts[0])
      case "index": return child(parts[0])+"["+child(parts[1])+"]"
      case "ref": case "namedRef": {
        const d = definitions.get(text)
        const key = kind==="ref" ? d?.[6]?.[1] : text
        const info = definitions.get(key)?.[2]
        const exported = publicType(info,parts,hint)
        if (exported) return exported
        if (rows.has(key) && !parts.length) return shape(key,hint)
        if (d?.[0]==="definition" && d[3][0]==="record" && !parts.length) return child(d[3])
        return "unknown"
      }
      case "kotlin": {
        const name=text.split(".").at(-1)
        if (!identifier.test(name) || !reserved.has(name)) throw Error("Missing exported Kotlin class "+text+" in "+hint)
        return name
      }
      case "object": return "object"
      case "record": return record(parts, hint)
      case "nullable": return child(parts[0]) + (text === "both" ? " | null | undefined" : text === "undefined" ? " | undefined" : " | null")
      case "array": case "readonlyArray": return (kind === "array" ? "Array<" : "ReadonlyArray<") + child(parts[0]) + ">"
      case "tuple": case "readonlyTuple": return (kind === "tuple" ? "" : "readonly ") + "[" + parts.map(child).join(", ") + "]"
      case "union": case "intersection": return "(" + parts.map(child).join(kind === "union" ? " | " : " & ") + ")"
      case "function": return "(" + fn([kind, text, ...parts], hint) + ")"
      case "text": return JSON.stringify(text)
      case "bool": if (text === "true" || text === "false") return text; break
      case "numeric": if (text && Number.isFinite(Number(text))) return String(Number(text)); break
      case "int": return "number"
      case "string": case "boolean": case "number": case "void": case "never":
      case "unknown": case "null": case "undefined": case "any": return kind
      case "dynamic": return "any"
      case "unsupported": case "reference": case "opaque": case "callable": return "unknown"
    }
    throw Error("Cannot emit " + kind + " in TypeScript declaration for " + hint)
  }
  return { render, aliases }
}

function edits(text, changes) {
  for (const [start, end, value] of changes.sort((a,b) => b[0] - a[0])) text = text.slice(0,start) + value + text.slice(end)
  return text
}

function parse(text, file = "module.d.mts") {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (src.parseDiagnostics.length) throw Error("Invalid " + file + ": " + src.parseDiagnostics[0].messageText)
  return src
}

// Keep the original syntax of a generic rule. A reduced Kotlin view (or
// even a single instantiated TsType) cannot recover const parameters,
// mapped key expressions, default arguments or the spelling of aliases.
function contract(symbol, namespace = false) {
  const signatures = parse(signatureDeclaration(symbol.signature)).statements
  if(signatures.length===1 && ts.isVariableStatement(signatures[0])){
    const {owner,name,vararg}=symbol.jsExport
    if(symbol.plan?.[0]!=="plan" || vararg!==undefined)
      throw Error("Cannot resolve imported call contract or bridge rest parameters for "+symbol.name)
    const type=signatures[0].declarationList.declarations[0].type.getText()
    const prefix=owner?"readonly ":namespace?"const ":"export declare const "
    return {text:prefix+name+": "+type+";",rest:-1}
  }
  const items = signatures.map(d=>renderSignature(symbol,namespace,d))
  if (!items.every(s=>s.rest===items[0].rest))
    throw Error("Inconsistent JS rest ABI in "+symbol.name)
  return {text:items.map(s=>s.text).join(symbol.jsExport.owner?"\n    ":"\n"),rest:items[0].rest}
}

function renderSignature(symbol,namespace,declaration) {
  const {name,inputs,vararg}=symbol.jsExport
  if (symbol.plan?.[0] !== "plan") throw Error("Cannot resolve exported @JsSignature for " + symbol.name)
  const parameters = declaration.parameters
  const rest = parameters.findIndex(p => p.dotDotDotToken)
  if (parameters.length !== inputs.length || (rest >= 0 && rest !== vararg) ||
      parameters.some(p => p.name.getText() === "this")) {
    throw Error("@JsSignature parameters do not match the exported Kotlin function " + symbol.name)
  }
  const result = symbol.suspend ? ts.factory.createTypeReferenceNode("Promise",[
    ts.factory.createTypeReferenceNode("Awaited",[declaration.type])]) : declaration.type
  const renamed = ts.factory.updateFunctionDeclaration(declaration, declaration.modifiers, undefined, name,
    declaration.typeParameters, parameters, result, undefined)
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
  const text = printer.printNode(ts.EmitHint.Unspecified, renamed, declaration.getSourceFile())
  if (symbol.jsExport.owner && rest>=0) throw Error("A method rest bridge would replace Kotlin dispatch for "+symbol.name)
  return { text:symbol.jsExport.owner ? text.replace(/^declare function /,"") :
    namespace ? text.replace(/^declare /,"") : "export " + text, rest }
}

// Change only the ESM export binding. Kotlin-to-Kotlin calls keep their
// original array ABI. Never edit the compiled function body or evaluate it.
function adaptExports(js, bridges, omitted, pairModule) {
  if (!bridges.size && !omitted.size) return js
  const file = parse(js, "module.mjs")
  const exports = new Map(), clauses = []
  for (const stmt of file.statements) {
    if (!ts.isExportDeclaration(stmt) || stmt.moduleSpecifier || !stmt.exportClause ||
        !ts.isNamedExports(stmt.exportClause)) continue
    clauses.push(stmt.exportClause)
    for (const e of stmt.exportClause.elements) exports.set(e.name.text, e)
  }
  const local = e => (e.propertyName ?? e.name).text
  const changes = [], wrappers = [], replacements = new Map()
  let pair = exports.has("Pair") ? local(exports.get("Pair")) : undefined
  for (const [name, { vararg, pairs }] of bridges) {
    const e = exports.get(name)
    if (!e) throw Error("Cannot find ESM binding for exported rest parameter of " + name)
    let bridge = "__kjs_" + name
    while (js.includes(bridge)) bridge += "_"
    const first = Array.from({length:vararg}, (_, i) => bridge + i)
    const rest = local(e) === "entries" ? "items" : "entries"
    const args = [...first, "..." + rest]
    let array = rest
    if (pairs) {
      if (!pair) {
        // In the per-module dev build Pair is exported by the stdlib ESM.
        const stdlib = file.statements.find(s => ts.isImportDeclaration(s) &&
          s.moduleSpecifier.text === "./kotlin-kotlin-stdlib.mjs")
        if (!stdlib && !pairModule) throw Error("Missing exported Kotlin Pair constructor for " + name)
        pair = "__kjsPair"
        while (js.includes(pair)) pair += "_"
        wrappers.push("import { Pair as " + pair + " } from " +
          (pairModule ? JSON.stringify(pairModule) : stdlib.moduleSpecifier.getText(file)) + ";")
      }
      array += ".map(([a, b]) => new " + pair + "(a, b))"
    }
    wrappers.push("function " + bridge + "(" + args.join(", ") + ") { return " + local(e) + "(" +
      [...first, array].join(", ") + "); }")
    replacements.set(e, bridge + " as " + name)
  }
  for (const clause of clauses) {
    if (!clause.elements.some(e => omitted.has(e.name.text) || replacements.has(e))) continue
    const entries = clause.elements.filter(e => !omitted.has(e.name.text)).map(e => replacements.get(e) ?? e.getText(file))
    changes.push([clause.getStart(file), clause.end, "{ " + entries.join(", ") + " }"])
  }
  if (wrappers.length) {
    const end = file.statements.end
    changes.push([end, end, "\n" + wrappers.join("\n")])
  }
  const result = edits(js, changes)
  if (changes.length) parse(result, "module.mjs")
  return result
}

// Kotlin implicitly exports Pair when it occurs in a vararg. Once all
// such parameters use the tuple bridge it is an implementation detail.
// Keep it when a normal Kotlin signature still exposes a Pair.
function cleanHelpers(source, paired, omitted) {
  const file = parse(source)
  const keep = new Set(file.statements)
  if (paired) {
    const helpers = file.statements.filter(s => s.name?.text === "Pair" &&
      (ts.isClassDeclaration(s) || ts.isModuleDeclaration(s)))
    if (helpers.some(s => ts.isClassDeclaration(s) && s.typeParameters?.length === 2) &&
        !file.statements.some(s => !helpers.includes(s) && /\bPair\s*[<.]/.test(s.getText(file)))) {
      for (const s of helpers) keep.delete(s)
      omitted.add("Pair")
    }
  }
  for (const s of keep) {
    if ((ts.isFunctionDeclaration(s) && s.name?.text === "KtSingleton" ||
         ts.isTypeAliasDeclaration(s) && s.name.text === "Nullable") &&
        !s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      const usage = new RegExp("\\b" + s.name.text + "\\b")
      if (![...keep].some(other => other !== s && usage.test(other.getText(file)))) keep.delete(s)
    }
  }
  if (!keep.size) return "export {}\n"
  return edits(source,file.statements.filter(s => !keep.has(s)).map(s => [s.pos,s.end,""])).trimStart()
}

const isStorage = type => type?.[0]==="nativeCollection" || type?.[0]==="nativeContainer"

// Kotlin prints its branded KtMutableMap/KtSet (sometimes inside Nullable).
// Keep that part, including type parameters and exported classes, so the
// result is still valid input to a Kotlin function. Add the native JS API.
function nativeResult(type,storage,file) {
  const [tag,kind,...parts]=storage
  if (!ts.isTypeReferenceNode(type)) throw Error("Unsupported native collection return in "+file.fileName)
  const label=type.typeName.getText(file)
  const args=type.typeArguments ?? []
  if (label==="Nullable" && args.length===1) return "Nullable<"+nativeResult(args[0],storage,file)+">"
  if (tag==="nativeContainer") {
    if (args.length!==1 || (label!==kind && !(kind==="Array" && label==="ReadonlyArray")))
      throw Error("Invalid "+kind+" container in "+file.fileName)
    return label+"<"+nativeResult(args[0],parts[0],file)+">"
  }
  const name=collectionNames.get(kind)
  if (!name) throw Error("Unsupported native collection return in "+file.fileName)
  if (args.length!==(name.endsWith("Map")?2:1)) throw Error("Invalid "+name+" return type")
  const values=args.map((t,i)=>parts[i] && parts[i][0]!=="missing"?nativeResult(t,parts[i],file):t.getText(file))
  return type.getText(file)+" & "+name+"<"+values.join(", ")+">"
}

// Non-ES modules retain Kotlin package namespaces. CommonJS wraps only
// the public binding, keeping internal Kotlin calls on their array ABI.
function wrapCommon(js, bridges) {
  for (const [key,{vararg,pairs}] of bridges) {
    const path = "module.exports"+key.split(".").map(part=>"["+JSON.stringify(part)+"]").join("")
    const args = Array.from({length:vararg},(_,i)=>"a"+i)
    const rest = pairs ? "items.map(([a,b])=>new module.exports.kotlin.Pair(a,b))" : "items"
    js += "\n"+path+" = (fn => ("+[...args,"...items"].join(",")+") => fn("+[...args,rest].join(",")+"))("+path+");\n"
  }
  return js
}

export function publicModule(js, types, index, libraries = [], pairModule, moduleKind="es") {
  const namespace = moduleKind!=="es"
  const keyOf = symbol => {
    const path = symbol.name.split(".").slice(0,-1-(symbol.jsExport.owner?.split(".").length ?? 0))
    return namespace && path.length ? path.join(".")+"." : ""
  }
  const own = new Map()
  const members = new Map()
  const memberId = (owner, name) => JSON.stringify([owner,name])
  const inherited = new Set()
  const nativeInherited = new Set(), suspendInherited = new Set()
  let paired = false
  for (const lib of libraries) for (const s of lib.symbols) if (s.jsExport && !s.jsExport.automatic && !namespace) {
    if (s.jsExport.owner) {
      const key = memberId(s.jsExport.owner,s.jsExport.name)
      // A single linked declaration cannot identify two different owners.
      members.set(key,members.has(key) ? null : s)
      continue
    }
    inherited.add(s.jsExport.name)
    if (s.suspend) suspendInherited.add(s.jsExport.name)
    if (isStorage(s.jsExport.output)) nativeInherited.add(s.jsExport.name)
    paired ||= !!s.jsExport.pairs
  }
  for (const symbol of index?.symbols ?? []) if (symbol.jsExport) {
    const {owner} = symbol.jsExport
    const name = keyOf(symbol)+symbol.jsExport.name
    if (owner) {
      const key = memberId(keyOf(symbol)+owner,symbol.jsExport.name)
      if (members.has(key)) throw Error("Ambiguous JS method "+owner+"."+name+". Use @JsName to disambiguate it.")
      members.set(key,symbol)
      continue
    }
    if (!ts.isIdentifierText(symbol.jsExport.name, ts.ScriptTarget.Latest)) throw Error("Invalid ESM export name " + name)
    if (own.has(name) || inherited.has(name)) throw Error("Ambiguous jsinfer export " + name + ". Use @JsName to disambiguate it.")
    own.set(name, symbol)
  }
  if (!own.size && !inherited.size && !members.size) return { js, types }
  const bridges = new Map(), contracts = new Map()
  for (const [name, s] of own) if (s.signature) {
    const rule = contract(s,namespace)
    contracts.set(name, rule.text)
    if (rule.rest >= 0) {
      bridges.set(name, s.jsExport)
      paired ||= !!s.jsExport.pairs
    }
  }
  if (types !== undefined) {
    const file = parse(types)
    const { render, aliases } = renderer([...libraries, ...(index ? [index] : [])],
      new Set(file.statements.map(stmt => stmt.name?.text)))
    const changes = []
    // The Kotlin linker also emits the exported functions of dependencies.
    // Those belong to their original npm entry, not this module. In particular
    // several dependencies may export the same name with different row types.
    function enhance(stmt, owner, prefix="", outer=stmt) {
      const ctor=ts.isConstructorDeclaration(stmt)
      if (!ctor && (!stmt.name || !stmt.type && !ts.isSetAccessorDeclaration(stmt))) return
      const label=ctor ? "constructor" : stmt.name.text
      const name = prefix+label
      if (!owner && inherited.has(name)) {
        if (!(suspendInherited.has(name) && ts.isTypeReferenceNode(stmt.type) && stmt.type.typeName.getText(file)==="Promise") &&
            !/\bjsinfer\b/.test(stmt.getText(file)) && !(nativeInherited.has(name) &&
            /\bKt(?:Mutable)?(?:Map|Set)\b/.test(stmt.type.getText(file))))
          throw Error("Conflicting JS export " + name + ". Use @JsName to disambiguate it.")
        changes.push([outer.pos, outer.end, ""])
        return
      }
      const s = owner ? members.get(memberId(prefix+owner.name.text,label)) : own.get(name)
      if (!s) return
      if (s.signature) {
        changes.push([stmt.getStart(file), stmt.end, owner ? contract(s,true).text : contracts.get(name)])
        return
      }
      const slot = (node, type, hint, suspend=false) => {
        if (type[0] === "missing" && !suspend) return
        if (!node) throw Error("Missing Kotlin type for " + hint)
        // The linker already emitted Promise<...>. Apply collection and
        // jsinfer projections to the payload, keeping the outer wrapper.
        if (suspend) {
          if (!ts.isTypeReferenceNode(node) || node.typeName.getText(file)!=="Promise" || node.typeArguments?.length!==1)
            throw Error("Missing Kotlin/JS Promise boundary for "+name)
          node=node.typeArguments[0]
        }
        let text=type[0]==="missing" ? node.getText(file) :
          isStorage(type) ? nativeResult(node,type,file) : render(type,hint)
        if (suspend && (stmt.typeParameters?.length || owner?.typeParameters?.length || /\bPromise(?:Like)?\s*</.test(text)))
          text="Awaited<"+text+">"
        if (type[0]==="missing" && text===node.getText(file)) return
        let end=node.end
        // The stock linker may append a /* Wrapper<T> */ placeholder after
        // an erased any node. Consume only the matching generated comment.
        if (type[0]==="externalType" && node.kind===ts.SyntaxKind.AnyKeyword) {
          const comment=/^\s*\/\*\s*([^\s<*]+)(?:<[^*]*>)?\s*\*\//.exec(types.slice(end))
          if(comment && comment[1].split(".").at(-1)===type[3][1].split(".").at(-1))
            end+=comment[0].length
        }
        changes.push([node.getStart(file), end, text])
      }
      const result=s.jsExport.output
      if (s.kind==="property") {
        // ESM top-level values are getter/setter objects. In classes and
        // other module kinds Kotlin exposes ordinary property access.
        if (!owner && !namespace && ts.isTypeLiteralNode(stmt.type)) {
          for (const m of stmt.type.members) {
            if (m.name?.text==="get") slot(m.type,result,label)
            if (m.name?.text==="set") slot(m.parameters[0].type,result,label)
          }
        } else slot(ts.isSetAccessorDeclaration(stmt)?stmt.parameters[0].type:stmt.type,result,label)
        return
      }
      s.jsExport.inputs.forEach((t,i) => slot(stmt.parameters[i]?.type, t, label + "Input" + i))
      if (s.kind!=="constructor") slot(stmt.type, result, label + "Result",s.suspend)
    }
    function scan(stmt,prefix="") {
      if (ts.isFunctionDeclaration(stmt)) enhance(stmt,null,prefix)
      else if (ts.isVariableStatement(stmt)) {
        for (const v of stmt.declarationList.declarations) enhance(v,null,prefix,stmt)
      } else if (stmt.name && (ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt))) {
        // Kotlin places object members on X.$metadata$.constructor, and
        // nested class declarations in their outer class's namespace.
        const singleton=prefix.endsWith(".$metadata$.") && stmt.name.text==="constructor"
        const owner=singleton ? {name:{text:prefix.slice(0,-".$metadata$.".length)}} : stmt
        for (const m of stmt.members) if (ts.isConstructorDeclaration(m) || ts.isMethodDeclaration(m) || ts.isMethodSignature(m) ||
            ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m) ||
            ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) enhance(m,owner,singleton?"":prefix)
      } else if (ts.isModuleDeclaration(stmt) && stmt.body) {
        const path=prefix+stmt.name.text+"."
        if (ts.isModuleBlock(stmt.body)) stmt.body.statements.forEach(child=>scan(child,path))
        else scan(stmt.body,path)
      }
    }
    file.statements.forEach(s=>scan(s))
    if (changes.length) {
      types = edits(types, changes).trimEnd() + "\n"
      if (aliases.length) types += aliases.join("\n") + "\n"
      if (!namespace) types = cleanHelpers(types, paired, inherited)
      parse(types)
    }
  }
  if (namespace) {
    if (bridges.size && moduleKind!=="commonjs") throw Error("Rest exports require ESM or CommonJS")
    return { js:wrapCommon(js,bridges), types }
  }
  return { js: adaptExports(js, bridges, inherited, pairModule), types }
}
