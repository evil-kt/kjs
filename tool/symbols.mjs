import { createHash } from "node:crypto"
import { relative, sep } from "node:path"
import {declarationOrigin} from "./origin.mjs"
import ts from "typescript"
import { packageName } from "../lib/bindings.js"
import { nativeCollection, nativeContainer } from "./type-ir.mjs"

const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0,24)
const identifier = /^[A-Za-z_]\w*$/
export function symbolSpaces(checker, exported) {
  const alias = exported.flags & ts.SymbolFlags.Alias
  const symbol = alias ? checker.getAliasedSymbol(exported) : exported
  const typeOnly = alias && checker.getTypeOnlyAliasDeclaration(exported)
  const type = !!(symbol.flags & ts.SymbolFlags.Type)
  const value = !typeOnly && !!(symbol.flags & ts.SymbolFlags.Value)
  const namespace = !!(symbol.flags & ts.SymbolFlags.Namespace)
  return {symbol,type,value,namespace}
}

export function symbolLabel(checker, item) {
  const {type,value,namespace}=symbolSpaces(checker,item)
  return [type && "type",value && "value",namespace && "namespace"].filter(Boolean).join(" + ")
}

export function importable(checker, exported) {
  if (!identifier.test(exported.name)) return false
  const {type,value} = symbolSpaces(checker,exported)
  return type || value
}

// Symbol identity belongs to a declaration. The import route names the ESM
// entry selected by the user, which may be a re-export in another module.
function identity(entry, name, origin, source, namespace, owner) {
  const declarationId = "decl_" + digest(owner,origin)
  return {id:"sym_"+digest(declarationId,namespace),declarationId,origin,source,name,
    module:entry.pkg,alias:entry.alias,export:name,runtime:entry.module,namespace}
}

export function pluginSymbol(entry,name,origin,owner) {
  return {...identity(entry,name,origin,{file:entry.source,offset:0},false,owner),
    type:null,value:{kind:"plugin"},bindings:[]}
}

function primitive(type) {
  if (type.flags & ts.TypeFlags.StringLike) return "String"
  if (type.flags & ts.TypeFlags.NumberLike) return "Double"
  if (type.flags & ts.TypeFlags.BooleanLike) return "Boolean"
  if (type.flags & ts.TypeFlags.Void) return "Unit"
}
// Both IDE and CLI can let K2 expand a direct alias of a native container.
// Only refer to TS built-ins or the alias's own parameters here. Other
// aliases retain the normal view and JVM evaluation path.
function nativeAlias(checker,decl) {
  if (!ts.isTypeAliasDeclaration(decl)) return
  const params=new Map((decl.typeParameters ?? []).map((p,i)=>[checker.getSymbolAtLocation(p.name),"T"+i]))
  function render(node) {
    if (ts.isParenthesizedTypeNode(node)) return render(node.type)
    if (ts.isArrayTypeNode(node)) {
      const item=render(node.elementType)
      return item && '@dev.kjs.JsView("kjs:resizable") kotlin.Array<'+item+'>'
    }
    if (!ts.isTypeReferenceNode(node)) {
      if (node.kind===ts.SyntaxKind.StringKeyword) return "kotlin.String"
      if (node.kind===ts.SyntaxKind.BooleanKeyword) return "kotlin.Boolean"
      if (node.kind===ts.SyntaxKind.NumberKeyword) return "kotlin.Double"
      return
    }
    const symbol=checker.getSymbolAtLocation(node.typeName)
    if (params.has(symbol)) return params.get(symbol)
    const kind=nativeCollection(symbol)
    if (!kind) return
    const args=node.typeArguments?.map(render)
    if (!args || args.some(t=>!t)) return
    const name={jsMap:"JsMap",readonlyMap:"JsReadonlyMap",jsSet:"JsSet",readonlySet:"JsReadonlySet"}[kind]
    return "kotlin.js.collections."+name+"<"+args.join(", ")+">"
  }
  if(ts.isArrayTypeNode(decl.type) || ts.isTypeReferenceNode(decl.type) &&
    nativeCollection(checker.getSymbolAtLocation(decl.type.typeName))) return render(decl.type)
}

export function tsSymbol(checker,entry,exported,root,owner) {
  const {symbol,type,value,namespace} = symbolSpaces(checker,exported)
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0]
  const file = decl?.getSourceFile()
  const fileName = file?.fileName ?? entry.source ?? entry.module
  const locations = relative(root,fileName).split(sep).join("/").split("node_modules/")
  const name = exported.name
  const origin = declarationOrigin(decl,root,symbol.name)
  const source = {file:fileName,offset:decl ? (decl.name ?? decl).getStart(file) : 0}
  const record = identity(entry,name,origin,source,namespace,locations.length>1 ? "npm" : owner)
  const shape = kind => "row_"+digest(owner,record.declarationId,kind)
  const definition = symbol.declarations?.find(d=>ts.isTypeAliasDeclaration(d) || ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d) || ts.isEnumDeclaration(d))
  const params = (definition?.typeParameters ?? []).map(p=>({name:p.name.text,optional:!!p.default}))
  const isEnum=definition && ts.isEnumDeclaration(definition)
  if (isEnum && value && symbol.flags & ts.SymbolFlags.ConstEnum)
    throw Error("A const enum has no portable runtime object: "+entry.pkg+"."+name)
  const typeInfo = type ? {kind:isEnum?"enum":definition && ts.isClassDeclaration(definition)?"class":
    definition && ts.isTypeAliasDeclaration(definition)?"alias":"interface",
    params,view:shape("type"),primitive:isEnum ? undefined : primitive(checker.getDeclaredTypeOfSymbol(symbol))} : null
  if (typeInfo?.kind==="alias") typeInfo.native=nativeAlias(checker,definition)
  if (typeInfo?.kind==="class") {
    const base=checker.getDeclaredTypeOfSymbol(symbol).getBaseTypes()?.[0]?.symbol
    const source=base?.valueDeclaration
    if (source && ts.isClassDeclaration(source) && !source.typeParameters?.length) {
      const lib=relative(root,source.getSourceFile().fileName).split(sep).includes("node_modules")
      const declarationId="decl_"+digest(lib?"npm":owner,declarationOrigin(source,root,base.name))
      typeInfo.baseClass="row_"+digest(owner,declarationId,"type")
    }
  }
  let valueInfo = null
  if (value) {
    let t=checker.getTypeOfSymbolAtLocation(symbol,decl ?? file)
    const containers=[]
    for (let i=0;i<12;i++) {
      if (checker.isArrayType(t)) {
        containers.push(t.symbol?.name==="ReadonlyArray"?"readonlyArray":"array")
        t=checker.getTypeArguments(t)[0]
      } else if (t.isUnion() && checker.getNonNullableType(t)!==t) {
        containers.push("nullable")
        t=checker.getNonNullableType(t)
      } else break
    }
    const construct=t.getConstructSignatures().length>0
    const call=t.getCallSignatures().length>0
    if (((call || construct) && t.getProperty("invoke")) || (call && construct && t.getProperty("newInstance"))) {
      throw new Error("Ambiguous invocation of "+entry.pkg+"."+name+": its JS member conflicts with invoke or newInstance")
    }
    const scalar=primitive(t)
    const kind = construct || typeInfo?.kind==="class" ? "constructor" :
      call && !containers.length && !namespace && !t.getProperties().length ? "function" :
      call ? "object" : scalar || checker.isArrayType(t) || t.isUnion() || !(t.flags & ts.TypeFlags.Object) ? "simple" : "object"
    const container=nativeContainer(t.symbol)
    const iterationKind=["iterator","iterable","iterableIterator"].includes(container)?container:undefined
    valueInfo={kind,construct,call,containers,primitive:scalar,collection:nativeCollection(t.symbol),
      asyncKind:iterationKind?undefined:container,iterationKind,
      view:kind==="constructor" || kind==="object"?shape("value"):undefined}
  }
  return {...record,type:typeInfo,value:valueInfo,bindings:[]}
}

// A stock FIR session has a real classifier and, for a paired value,
// its companion object. The CLI expands defaults before type resolution.
// Kotlin reads the alias from source. FIR supplies all of its members.
export function editorAlias(record,names,full=false) {
  const type=record.type
  if (!type || type.primitive || record.value && !record.value.view) return
  const label=record.origin.split("#").at(-1).split(".").at(-1)
  const token=identifier.test(label) ? label : "JsType"
  const paired=!!record.value?.view
  const args=type.params.map((_,i)=>"T"+i)
  const arity=full?args.length:Math.min(args.length,Math.max(1,type.params.findLastIndex(p=>!p.optional)+1))
  const parameters=arity ? "<"+args.slice(0,arity).join(", ")+">" : ""
  if (type.native && !paired && arity===args.length) return "typealias "+packageName(record.export)+parameters+" = "+type.native
  names[type.view]=token
  const pkg="dev.kjs.editor.named."+(paired?"runtime.":"")+type.view
  return "typealias "+packageName(record.export)+parameters+" = "+pkg+"."+packageName(token)+parameters
}

export function symbolLines(record, ordinary) {
  const name=packageName(record.export)
  const lines=[]
  if (record.type) {
    const {params,primitive,view}=record.type
    const generics=params.length ? "<"+params.map((_,i)=>"T"+i).join(", ")+">" : ""
    lines.push("typealias "+name+generics+" = "+(primitive ?? ('@dev.kjs.JsView("'+view+'") dev.kjs.jsinfer')))
  }
  const value=record.value
  if (value?.view || value?.primitive && value.containers?.length) {
    let type=value.primitive ?? ('@dev.kjs.JsView("'+value.view+'") dev.kjs.jsinfer')
    if (value.collection || value.asyncKind || value.iterationKind) {
      // Route a non-callable imported value through the same native FIR
      // alias expansion as a named TS type. This emits no JS declaration.
      // Two re-exports can share one view in this same binding file.
      const alias="__kjs_native_"+digest(record.declarationId,record.export)
      lines.push("private typealias "+alias+" = "+type)
      type=alias
    }
    for (const kind of [...value.containers].reverse())
      type=kind==="nullable"?type+"?":"Array<"+(kind==="readonlyArray"?"out ":"")+type+">"
    lines.push("external val "+name+": "+type)
  } else if (value) lines.push(ordinary())
  return lines.filter(Boolean).join("\n")
}
