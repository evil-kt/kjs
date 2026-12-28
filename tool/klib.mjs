// Native Kotlin symbols, member signatures and @JsSignature already live in
// linkdata. The resource adds the TS facts lost by projection to Kotlin types.
// Never resolve producer paths or evaluate producer JS when reading it.
import { createHash } from "node:crypto"
import { projectedName } from "./module-names.mjs"
import { readFileSync, writeFileSync } from "node:fs"
import { unzipSync, zipSync } from "fflate"
import { inspectLibrary, libraryProjection, projectionEntry, projectionLimit } from "../lib/packages.js"
import { binaryNames, collectionNames, node, version } from "./type-ir.mjs"

// v3 adds named declarations and portable operations. Retain the v2 row
// format for structural libraries and read v1 class-backed dependencies.
const format = 2
const namedFormat = 3
const hash = bytes => createHash("sha256").update(bytes).digest("hex")
const digest = value => hash(JSON.stringify(value))
const identified = value => ({ ...value, digest: digest(value) })
const shape = /^(?:row|lazy|Shape|Deferred)_[a-f0-9]{24}$/
const qualified = /^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)+$/

// Location strings are useful during inference. A portable declaration must
// survive moving the producer and may never refer to a local source file.
function portableNames(raw, module) {
  const ids = new Map()
  // Definition tables contain module-specific row IDs. Never let two
  // independently compiled consumers of the same npm class override one
  // another's definitions in TypeSnapshot. Preserve the origin and brand.
  for (const d of raw.catalog?.slice(2) ?? []) if (d[0]==="definition")
    ids.set(d[1],"decl_"+digest([module, /^decl_[a-f0-9]{24}$/.test(d[1]) ? d[1] : ids.size]).slice(0,24))
  for (const tree of [...raw.types,...(raw.catalog?[raw.catalog]:[])]) visit(tree,t=>{
    if (t[0]==="signature") t[1]=""
    if (t[0]==="definition" || t[0]==="ref") t[1]=ids.get(t[1]) ?? t[1]
    if (t[0]==="public" || t[0]==="path") t[1]=""
    if (t[0]==="brand" || t[0]==="privateBrand" || t[0]==="optionalBrand") {
      if (!/^(?:private_decl_|brand_)[0-9a-f]{24}$/.test(t[1])) t[1]="brand_"+digest([module,t[1]]).slice(0,24)
    }
    if (t[0]==="named") t[2].splice(4) // omit local runtime and checker handles
  })
}

// Portable calls carry an operation ID and a signature only. In particular
// a library cannot nominate an arbitrary Kotlin function as its adapter.
export function verifyInvocation(call) {
  const [kind,op,context,result,...args] = call
  const names = new Set()
  if (kind!=="invoke" || !/^[\w.-]+:[a-zA-Z_]\w*$/.test(op) ||
      context?.[0]!=="context" || context.length!==2 || context[1]!=="" && !qualified.test(context[1]) ||
      result?.[0]!=="result" || result.length!==2 || !projectedName(result[1])) throw Error("Invalid kjs invoke contract")
  const generics=new Set()
  if (args[0]?.[0]==="generics") for(const [kind,name,...bounds] of args.shift().slice(2)) {
    if(kind!=="generic" || !/^[A-Za-z_]\w*$/.test(name) || generics.has(name) || bounds.length>1)
      throw Error("Invalid invoke generic for "+op)
    generics.add(name)
    for (const bound of bounds) visit(bound,([kind])=>{
      if (!["string","boolean","number","record","val","var","val?","var?","unknown","object"].includes(kind))
        throw Error("Nonportable invoke bound for "+op)
    })
  }
  const keys=args[0]?.[0]==="keys" ? args.shift().slice(2) : []
  for (const arg of args) {
    if (!["required","optional"].includes(arg?.[0]) || !/^[A-Za-z_]\w*$/.test(arg[1]) ||
        arg.length!==3 || names.has(arg[1])) throw Error("Invalid invoke parameter for "+op)
    names.add(arg[1])
    visit(arg[2],t=>{
      if (t[0]==="param" && !generics.has(t[1])) throw Error("Unknown invoke type parameter "+t[1])
      if (["lowering","adapter","invoke","deferred","pending","remoteMethod"].includes(t[0]))
        throw Error("Nonportable invoke parameter for "+op)
    })
  }
  // A renamed input may free its Kotlin name for another wire property
  // (e.g. contentProp -> content and content -> dsl:content).
  const destinations=new Set(names)
  for (const [,name] of keys) destinations.delete(name)
  for(const [kind,name,target] of keys) {
    if(kind!=="key" || !names.has(name) || target?.[0]!=="property" || !/^[A-Za-z_][\w:.-]*$/.test(target[1]) ||
        destinations.has(target[1]) || !names.delete(name)) throw Error("Invalid invoke property for "+op)
    destinations.add(target[1])
  }
  return call
}

// The type IR is data, not a serialized TS Program. Bound both depth and size
// before passing any dependency-supplied tree to the compiler or the editor.
function visit(t, action, depth = 0) {
  if (depth > 96 || !Array.isArray(t) || typeof t[0] !== "string" || !/^[A-Za-z][A-Za-z0-9?]*$/.test(t[0]) ||
      typeof t[1] !== "string" || t.length > 65536) throw Error("invalid projection IR")
  if (t[0]==="binary" && (t.length!==2 || !binaryNames.has(t[1]))) throw Error("Invalid binary platform type")
  if (t[0]==="externalType") {
    const [,name,module,origin,...args]=t
    const contract=origin?.[2]
    if(!/^[A-Za-z_$][\w$]*$/.test(name) || module?.[0]!=="module" ||
        !/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*(?:\/[\w~-][\w.~-]*)*$/.test(module[1]) ||
        origin?.[0]!=="origin" || !/^[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*$/u.test(origin[1]) ||
        contract?.[0]!=="v1" || !["val","var"].includes(contract[2]?.[0]) ||
        (contract[1] && (!/^[A-Za-z_$][\w$]*$/.test(contract[1]) || args.length!==1)))
      throw Error("Invalid @JsType contract for "+name+" from "+(origin?.[1]||"missing origin"))
  }
  action(t)
  for (let i = 2; i < t.length; i++) visit(t[i], action, depth + 1)
}

// A TS definition ID normally includes a file name and line number. Use the
// rule's own declaration table as a namespace, including for standard-library
// aliases such as Pick and Readonly. Never rewrite literal TS string types.
function relocate(plan, id) {
  const definitions = new Map(plan[2].slice(2).map((definition, i) => [definition[1], id + "/type/" + i]))
  let branded = false
  visit(plan, t => {
    switch (t[0]) {
      case "signature": t[1] = id; break
      case "definition":
      case "ref": {
        const key = definitions.get(t[1])
        if (!key) throw Error("Unbound TS definition in " + id)
        t[1] = key
        break
      }
      case "brand":
      case "optionalBrand":
      case "privateBrand":
        if (!/^(?:brand_|private_decl_)[a-f0-9]{24}$/.test(t[1])) branded = true
    }
  })
  // Keep the original Kotlin declaration usable. Never send a nominal
  // producer identity to another Program as a structural substitute.
  return branded ? node("invalid", "KLIB rule requires the original TS brand for " + id) : plan
}

function verify(data, module) {
  const accepted = data.catalog ? data.format===namedFormat : [1,format].includes(data.format)
  if (!accepted || data.irVersion !== version || data.module !== module) {
    throw Error(`expected projection format ${data.catalog?namedFormat:format}, ${version}, module ${module}`)
  }
  if (![data.types, data.symbols, data.references].every(Array.isArray)) throw Error("invalid projection index")
  const ids = new Set(), used = new Set(), symbols = new Set()
  const declarations = new Set()
  if (data.catalog) {
    const {tree, digest: expected} = data.catalog
    if (tree?.[0]!=="catalog" || digest({tree})!==expected || tree.slice(2).some(d=>
      d[0]==="definition" ? !/^decl_[a-f0-9]{24}$/.test(d[1]) || d[2]?.[0]!=="generics" :
      d[0]!=="named" || !shape.test(d[1]) || !["type","value"].includes(d[2]?.[0]) || d[3]?.[0]!=="generics"))
      throw Error("invalid named TS declaration catalog in "+module)
    for (const declaration of tree.slice(2)) {
      if (declarations.has(declaration[1])) throw Error("duplicate named TS declaration "+declaration[1])
      declarations.add(declaration[1])
    }
    visit(tree,([kind])=>{
      if (["constructor","adapter","lowering","invoke"].includes(kind)) throw Error("nonportable TS declaration "+kind)
    })
    visit(tree,([kind,key])=>{
      if (kind==="ref" && !declarations.has(key)) throw Error("missing named TS dependency "+key)
    })
  }
  for (const { digest: expected, ...item } of [...data.types, ...data.symbols]) {
    if (digest(item) !== expected) throw Error("stale projection " + item.id)
  }
  for (const { id, tree } of data.types) {
    if (!shape.test(id) || ids.has(id) || tree?.[0] !== "projection" || tree[1] !== id || !["record", "opaque", "reference"].includes(tree[2]?.[0])) {
      throw Error("invalid projection " + id)
    }
    ids.add(id)
    if (tree[2][0]==="reference" && (!data.catalog || tree[3]?.[0]!=="application"))
      throw Error("missing named declaration for "+id)
    if (tree[3]?.[0]==="invoke") {
      if (tree[2][0]!=="record") throw Error("Invalid kjs view "+id)
      tree.slice(3).forEach(verifyInvocation)
    }
    visit(tree, ([kind, key, detail,...parts]) => {
      if (kind === "shape") used.add(key)
      if (kind==="operation" && (detail?.[0]!=="action" || !["construct","call","method"].includes(detail[1]) ||
          !parts.length || parts.some(sig=>sig[0]!=="unsupported" &&
            (sig[0]!=="signature" || sig[2]?.[0]!=="generics" || sig[3]?.[0]!=="params" || !sig[4]))))
        throw Error("invalid JS operation in "+id)
      if (kind==="application" && (!shape.test(key) || !["type","value"].includes(detail?.[0]) ||
          !declarations.has(key) || parts[0]?.[0]!=="args" ||
          detail?.[2]?.[0]!=="module" || detail?.[3]?.[0]!=="origin" || !/^[A-Za-z_]\w*$/.test(detail[1]) ||
          detail[2][1] && !/^(?:@?[\w.-]+[/:])*[\w.-]+$/.test(detail[2][1]))) throw Error("invalid public TS name in "+id)
      if (kind === "deferred" || kind === "pending" && detail?.[0] !== "hint" ||
          kind === "remoteMethod" && detail?.[0] !== "arity") throw Error("nonportable member " + id + "." + key)
    })
  }
  for (const ref of data.references) {
    if (!shape.test(ref.id) || ids.has(ref.id) || !ref.module || !ref.digest) throw Error("invalid reference " + ref.id)
    ids.add(ref.id)
  }
  for (const symbol of data.symbols) {
    if (symbol.suspend!==undefined && (symbol.kind!=="function" || typeof symbol.suspend!=="boolean"))
      throw Error("invalid coroutine signature in "+module)
    if (!symbol.name || !symbol.id || symbols.has(symbol.id) || !Array.isArray(symbol.types)) throw Error("invalid symbol " + symbol.name)
    symbols.add(symbol.id)
    for (const key of symbol.types) if (!ids.has(key)) throw Error("missing " + key + " for " + symbol.name)
    if (symbol.jsExport) {
      const { name, inputs, output, vararg, pairs, owner } = symbol.jsExport
      if (output?.[0]==="nativeCollection" || output?.[0]==="nativeContainer") visit(output,([kind,key,...children])=>{
        if (kind==="missing" && !children.length) return
        if (kind==="nativeContainer" && ["Promise","PromiseLike","AsyncIterable","Array","Iterable","Iterator","IterableIterator"].includes(key) &&
            children.length===1 && ["nativeCollection","nativeContainer"].includes(children[0]?.[0])) return
        if (kind!=="nativeCollection" || !collectionNames.has(key) ||
            children.length && children.length!==(key.endsWith("Map")?2:1))
          throw Error("invalid native collection export "+symbol.name)
      })
      if (!["function","property","constructor"].includes(symbol.kind) ||
          (symbol.jsExport.automatic!==undefined && typeof symbol.jsExport.automatic!=="boolean") ||
          (symbol.kind==="constructor" && (!owner || symbol.signature!==undefined)) ||
          symbol.kind==="property" && (inputs?.length!==0 || symbol.signature!==undefined || vararg!==undefined) ||
          typeof name !== "string" || !name || !Array.isArray(inputs) ||
          (owner !== undefined && (typeof owner !== "string" || !owner)) ||
          (vararg !== undefined && (!Number.isSafeInteger(vararg) || vararg < 0 || vararg >= inputs.length)) ||
          (pairs !== undefined && (pairs !== true || vararg === undefined))) throw Error("invalid JS export " + symbol.name)
      for (const slot of [...inputs, output]) visit(slot, ([kind, key]) => {
        if (kind === "shape" && !symbol.types.includes(key)) throw Error("unbound JS export type in " + symbol.name)
      })
    }
    if (symbol.plan) {
      if (symbol.plan[0] === "invalid" && typeof symbol.signature === "string" && typeof symbol.plan[1] === "string") continue
      if (typeof symbol.signature !== "string" || symbol.plan[0] !== "plan" || symbol.plan[1] !== version ||
          symbol.plan[2]?.[0] !== "definitions" || symbol.plan[3]?.[1] !== "__signature") {
        throw Error("invalid call rule for " + symbol.name)
      }
      const defs = new Set(symbol.plan[2].slice(2).map(t => t[1]))
      visit(symbol.plan, ([kind, value]) => {
        if (kind === "ref" && !defs.has(value)) throw Error("missing TS definition for " + symbol.name)
      })
    }
  }
  for (const id of used) if (!ids.has(id)) throw Error("missing nested projection " + id)
  return data
}

// The row digest alone cannot detect a changed method body in its
// declaration table, or a different definition behind a delayed member.
// Pin a published dependency's type graph without pinning implementation IR.
function graphDigest(lib) {
  return digest([lib.catalog?.digest ?? null,lib.types.map(t=>t.digest),lib.references])
}
function owners(indices) {
  const table = new Map()
  for (const lib of indices) {
    const {module,types} = lib
    const graph = graphDigest(lib)
    for (const { id, digest } of types) {
      const previous = table.get(id)
      if (previous) throw Error(`Conflicting projection ${id} in ${module} and ${previous.module}`)
      table.set(id, { module, id, digest, graph })
    }
  }
  return table
}

export function projectionLibraries(paths) {
  const result = [], loaded = new Map(), catalog = new Map(), rules = new Map()
  for (const path of paths) {
    const text = libraryProjection(path)
    if (!text) continue
    try {
      const {module,sha256} = inspectLibrary(path)
      const old = loaded.get(module)
      if (old?.sha256===sha256) continue
      if (old) throw Error("Conflicting KLIB "+module+" already loaded from "+old.path)
      loaded.set(module,{path,sha256})
      const lib = verify(JSON.parse(text),module)
      function unique(table,key,signature) {
        const prev = table.get(key)
        if (prev && prev.signature!==signature)
          throw Error("Conflicting TS declaration "+key+" in "+module+" and "+prev.module+" ("+prev.path+")")
        table.set(key,{signature,module,path})
      }
      for (const entry of lib.catalog?.tree.slice(2) ?? []) unique(catalog,entry[1],digest(entry))
      for (const s of lib.symbols) if (s.plan) unique(rules,s.name+" "+s.signature,digest(s.plan[0]==="plan"?relocate(structuredClone(s.plan),"contract"):s.plan))
      result.push(lib)
    }
    catch (error) { throw Error(`Invalid kjs KLIB ${path}: ${error.message}`, { cause: error }) }
  }
  const table = owners(result)
  for (const { module, references, symbols } of result) for (const ref of references) {
    const found = table.get(ref.id)
    if (found?.module !== ref.module || found.digest !== ref.digest || ref.graph && ref.graph!==found.graph) {
      const using=symbols.filter(s=>s.types.includes(ref.id)).map(s=>s.name)
      throw Error(`Missing or stale projection ${ref.module}.${ref.id} required by ${module} ${using.join(", ")}`+
        " ("+loaded.get(module).path+"). "+(found?"Resolved "+loaded.get(found.module).path+". ":"")+"Rebuild the dependent KLIB.")
    }
  }
  return result
}

export function snapshotLibrary({ module, symbols, types, catalog }) {
  const rules = symbols.filter(s => s.plan).map(s => node("rule", s.name, node("contract", s.signature), s.plan))
  return node("library", module, ...types.map(t => t.tree), ...rules,...(catalog?[catalog.tree]:[]))
}

// Write only into a staged KLIB. The manifest binds the resource to the
// archive, and npm integrity (when present) covers the final bytes.
export function embedProjections(klib, draft, module, libraries) {
  const raw = JSON.parse(readFileSync(draft, "utf8"))
  portableNames(raw,module)
  const table = owners(libraries)
  const data = verify({ format:raw.catalog?namedFormat:format, irVersion: raw.irVersion, module,
    ...(raw.catalog ? {catalog:identified({tree:raw.catalog})} : {}),
    symbols: raw.symbols.map(s => {
      const id = module + "/" + s.kind + "/" + s.name + "#" + digest(s.parameters).slice(0, 24)
      if (s.plan) s.plan = relocate(s.plan, id)
      return identified({ id, ...s })
    }),
    types: raw.types.map(tree => identified({ id: tree[1], tree })),
    references: raw.references.map(id => {
      const ref = table.get(id)
      if (!ref) throw Error("Unknown imported projection " + id + " in " + module)
      return ref
    })
  }, module)
  const bytes = Buffer.from(JSON.stringify(data))
  if (bytes.length > projectionLimit) throw Error("Oversized kjs projection index in " + module)
  const entries = unzipSync(readFileSync(klib))
  const manifest = Buffer.from(entries["default/manifest"]).toString().trimEnd()
  if (!manifest.split(/\r?\n/).includes("unique_name=" + module)) throw Error("Wrong KLIB owner for " + module)
  entries["default/manifest"] = Buffer.from(manifest + "\nkjs_projection_sha256=" + hash(bytes) + "\n")
  entries[projectionEntry] = bytes
  writeFileSync(klib, zipSync(entries, { mtime: new Date(2000, 0, 1) }))
  return data
}
