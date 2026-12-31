// ECMAScript boundary for the JetBrains syntax-api dependency only. The
// scanner, Kotlin grammar and light tree all come from the generated module.
import { flex, merging, invokeSyntax } from "./kjs-kmr-syntax-runtime.mjs"

export class FlexAdapter {
  constructor(scanner) { this.__lexer = flex(scanner) }
}
export class MergingLexerAdapter {
  constructor(base, types) { this.__lexer = merging(this, base.__lexer, types) }
}
export class SyntaxTreeBuilderAdapter {
  constructor(builder) { this.__builder = builder }
}

export class Int2IntOpenHashMap extends Map {
  get(key) { return super.get(key) ?? 0 }
  containsValue(id) {
    for (const n of this.values()) if (id === n) return true
    return false
  }
}

const singletons = new Map()
export function singleton(name) {
  if (!singletons.has(name)) singletons.set(name, Object.freeze({name}))
  return singletons.get(name)
}

function iterator(items) {
  const iter = items[Symbol.iterator]()
  let row
  return {
    hasNext() { return !(row ??= iter.next()).done },
    next() {
      if (!this.hasNext()) throw Error("Iterator exhausted")
      const item = row.value
      row = undefined
      return item
    },
  }
}

function setOp(set, key, operand) {
  switch (key) {
    case "contains": return set.has(operand)
    case "iterator": return iterator(set)
    case "intersect": return new Set([...set].filter(type=>operand.has(type)))
    case "plus":
    case "minus": {
      const result = new Set(set)
      const elements = operand?.[Symbol.iterator] ? operand : [operand]
      for (const type of elements) {
        if (key === "plus") result.add(type)
        else result.delete(type)
      }
      return result
    }
    default: throw Error("Unknown token set operation " + key)
  }
}

function slot(name) {
  const accessor = /^<(get|set)-(.*)>$/.exec(name)
  return "__syn_" + (accessor ? accessor[1] + "_" + accessor[2] : name)
}

// Calls on a source override dispatch through its slot. A super call skips
// the source override and forwards to the wrapped library builder.
export function call(owner, name, receiver, args, base) {
  if (owner === "syntax") {
    if (name === "syntaxElementTypeSetOf" || name === "asSyntaxElementTypeSet") return new Set(args[0])
    if (name === "emptySyntaxElementTypeSet") return new Set()
  }
  if (owner === "SyntaxElementTypeSet") return setOp(receiver,name,args[0])
  if (owner === "Int2IntOpenHashMap" || owner === "MutableInt2IntMap") return receiver[name](...args)
  if (receiver != null) {
    const key = slot(name)
    if (!base && typeof receiver[key] === "function") return receiver[key](...args)
    if (receiver instanceof SyntaxTreeBuilderAdapter) {
      return call("SyntaxTreeBuilder",name,receiver.__builder,args,false)
    }
    if (receiver instanceof FlexAdapter || receiver instanceof MergingLexerAdapter) receiver = receiver.__lexer
  }
  return invokeSyntax(owner,receiver,name,args)
}
