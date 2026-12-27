// Adapter between the FIR type vocabulary and the existing TS checker probe.
// The checker never receives untrusted TypeScript source for Kotlin arguments.
import { collectionNames, node } from "./type-ir.mjs"

const primitives = new Map([["String", "string"], ["Int", "int"], ["Double", "number"],
  ["Boolean", "boolean"], ["Unit", "void"], ["Nothing", "never"], ["Any", "unknown"]])

export function projected([kind, value, fields], rows, owner) {
  if (kind === "binary") return node("binary",value)
  if (kind === "carrier") return [...value, projected(fields, rows, owner)]
  if (kind === "self") return node("shape", owner)
  if (kind === "param") return node("param", value)
  if (kind === "objectBound") return node("object")
  if (kind === "keyof") return node("keys","",node("param",value))
  if (kind === "context") return node("context", "", ...value.map(([i, types]) =>
    node("inputs", i, ...types.map(t => projected(t, rows)))))
  if (kind === "object") {
    const id = rows.get(value)?.origin ? value : ""
    return node("record", id, ...fields.map(([key, t]) => {
      if (t[0] === "method") return node("remoteMethod", key, node("arity", t[1]))
      if (t[0] === "operator") return node("operator",key,projected(t[1],rows,id))
      if (t[0] === "pending") return node("pending", key, node("hint", t[1]))
      const prop = ["var", "var?", "val?"].includes(t[0])
      return node(prop ? t[0] : "val", key, projected(prop ? t[1] : t, rows, id),
        ...(prop && t[2] ? [projected(t[2], rows)] : []))
    }))
  }
  if (kind === "nullable" || kind === "undefinable" || kind === "nullish") {
    return node("union", "", projected(value, rows, owner), ...(kind === "undefinable" ? [] : [node("null")]),
      ...(kind === "nullable" ? [] : [node("undefined")]))
  }
  if (["array","readonlyArray","promise","promiseLike","asyncIterable","iterable","iterator","iterableIterator"].includes(kind)) return node(kind, "", projected(value, rows, owner))
  if (collectionNames.has(kind)) return node(kind,"",...value.map(t=>projected(t,rows,owner)))
  if (kind === "deferred") {
    const preview = rows.get(value)?.preview
    return node("deferred",value,...(preview?[preview]:[]))
  }
  if (["text", "numeric", "bool"].includes(kind)) return node(kind, value)
  if (["dynamic", "undefined", "null", "callable"].includes(kind)) return node(kind)
  if (kind === "optionalFunction") return node(kind,fields,...value.map(t=>projected(t,rows)))
  if (kind === "function" || kind === "variadic" || kind === "union")
    return node(kind, "", ...value.map(t => projected(t, rows)))
  if (primitives.has(kind)) return node(primitives.get(kind))
  throw new Error("Invalid TS projection " + kind)
}

function argument([kind, text, ...parts], records) {
  const convert = t => argument(t, records)
  const field = ([access,name,child,...checks]) => {
    const value = convert(child)
    if (access === "operator" && name === "invoke") {
      for (const [tag,key,constraint] of checks) {
        const index = Number(key)
        if (tag !== "literal" || !Number.isSafeInteger(index) || index<0 || index>=value.params.length)
          throw new Error("Invalid callable parameter constraint")
        value.params[index] = convert(constraint)
      }
    }
    return [access,name,value]
  }
  switch (kind) {
    case "text": return text
    case "numeric": return Number(text)
    case "bool": return text === "true"
    case "null": return null
    case "lambda": return { type: kind, arity: Number(text) }
    case "binary": return {type:kind,name:text}
    case "externalType": return {type:kind, module:parts[0][1], name:text, arguments:parts.slice(2).map(convert)}
    case "pair": return { type: "pair", left: convert(parts[0]), right: convert(parts[1]) }
    case "list": return parts.map(convert)
    case "function": return { type: kind, params: parts.slice(0, -1).map(convert), result: convert(parts.at(-1)),
      ...(text==="rest"?{rest:true}:text?{min:Number(text)}:{}) }
    case "fn": return { type:"function", params:parts[0].slice(2).map(p=>convert(p[2])), result:convert(parts[1]) }
    case "instance": {
      const [,path,head]=parts[1]
      if (path && head?.[0] === "ref") return convert(node("application",path,...head.slice(2)))
      return convert(parts[0])
    }
    case "application":
    case "frozen": return { type:"application", path:text, frozen:kind==="frozen", arguments:parts.map(convert) }
    case "exportValue": return {type:"exportValue",path:text,containers:parts[0]?.[1]}
    case "slot": {
      const [pos,arity,source]=parts
      if (pos?.[0]!=="position" || arity?.[0]!=="arity" || source?.[0]!=="shape")
        throw new Error("Invalid declaration slot")
      return {type:"slot",path:text,pos:Number(pos[1]),arity:Number(arity[1]),source:source[1]}
    }
    case "union": return { type: kind, variants: parts.map(convert) }
    case "record": return { type: kind, fields: parts.map(field) }
    case "promise": case "promiseLike": case "asyncIterable": case "iterable": case "iterator": case "iterableIterator": return { type: kind, item: convert(parts[0]) }
    case "jsMap": case "readonlyMap": case "jsSet": case "readonlySet":
      return {type:kind, arguments:parts.map(convert)}
    case "array":
    case "readonlyArray": {
      const [,path,head]=parts[1] ?? []
      if (text!=="KotlinArray" && path && head?.[0] === "ref") return convert(node("application",path,...head.slice(2)))
      return { type: kind, item: convert(parts[0]) }
    }
    case "nullable": return { ...convert(parts[0]), nullable: text !== "undefined", undefinable: !!text }
    case "shape": {
      const row = records.get(text)
      if (!row) return { type: text }
      if (["application","frozen","exportValue"].includes(row[0])) return convert(row)
      return { type: "record", fields: row.slice(2).map(field) }
    }
    case "int": return { type: kind, literal: text || undefined }
    default: return { type: kind }
  }
}

export function checkerCall(compiler, request) {
  const records = new Map(request.rows)
  if (request.op === "expand" || request.op === "member") {
    const target = request.target && argument(request.target, records)
    return projected(compiler.expand(request.name, request.member, target), compiler.rows)
  }
  const args = request.args.map(t => argument(t, records))
  const target = request.target && argument(request.target,records)
  const result = compiler.infer(request.name, args, request.signature, request.types?.map(t => argument(t, records)), true,target,request.action,request.carrier)
  if (result.error) return node("error", result.error, node("path", result.path ?? result.index))
  if (result.sameInput !== undefined) return node("input",String(result.sameInput))
  return projected(result.type, compiler.rows)
}
