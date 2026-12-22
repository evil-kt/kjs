import ts from "typescript"

// Compile small sufficient conditions for arguments whose full types are
// expensive to instantiate. This pass sees the declaration Program only.
// Never compare individual Kotlin calls here or serialize a TS object ID.
const F = ts.TypeFlags
const choices = t => t.isUnion() ? t.types : [t]
const scalar = new Map([[F.String, "string"], [F.Number, "number"], [F.Boolean, "boolean"]])

export function resultPolicy(signatures) {
  if (signatures.length === 1) {
    const s = signatures[0]
    return !s.typeParameters?.length && !s.thisParameter ? { slot: 0, policy: "" } : null
  }
  const slot = signatures.findIndex(s => !s.typeParameters?.length && !s.thisParameter)
  if (slot < 0) return null
  const type = signatures[slot].getReturnType()
  // ReturnType<typeof f> denotes the last overload. A closed overload
  // makes this safe only if all candidates have the exact same return.
  if (signatures.every(s => s.getReturnType() === type)) return { slot, policy: "shared" }
  const empty = signatures.filter(s => s.minArgumentCount === 0)
  if (empty.length === 1 && !empty[0].typeParameters?.length && !empty[0].thisParameter) {
    return { slot: signatures.indexOf(empty[0]), policy: "zero" }
  }
  return null
}

export function attachFacts(checker, file, entries, node, exported) {
  const types = new Map()
  const applications = new Map()
  const typeOf = s => checker.getTypeOfSymbolAtLocation(s, file)
  const global = checker.resolveName("Function", undefined, ts.SymbolFlags.Type, false)
  const fn = global && checker.getDeclaredTypeOfSymbol(global)
  const optionShapes = new Map()
  const origin = t => types.get(t)
  const isApplication = t => t.target && t.target !== t
  // Multiple producers can have different projection IDs, but the same
  // declaration type. Group them once; consumer metadata uses short keys.
  for (const { calls, signatures } of entries) {
    for (const [i, sig] of signatures.entries()) {
      const result = sig[5]
      if (result?.[0] !== "fixed" || result[2][0] !== "record" || !result[2][1]) continue
      const t = calls[i].getReturnType()
      if (types.has(t)) continue
      types.set(t, String(types.size + 1))
      if (isApplication(t)) {
        if (!applications.has(t.target)) applications.set(t.target, [])
        applications.get(t.target).push(t)
      }
    }
  }

  // Optional fields with a complex type still reserve their names. An
  // index signature accepting any must not hide an incompatible named key.
  function options(t) {
    if (!(t.flags & (F.Object | F.Intersection)) || checker.isArrayType(t) ||
        t.getCallSignatures().length || t.getConstructSignatures().length) return
    if (optionShapes.has(t)) return optionShapes.get(t)
    const all = checker.getPropertiesOfType(t)
    if (all.length > 256 || all.some(p => !(p.flags & ts.SymbolFlags.Optional))) return
    const index = checker.getIndexInfosOfType(t)
    if (index.some(i => !(i.type.flags & (F.Any | F.Unknown)))) return node("options", "empty")
    const open = index.some(i => i.keyType.flags === F.String)
    const fields = []
    for (const prop of all) {
      if (prop.name.startsWith("__@")) continue
      const type = checker.getNonNullableType(typeOf(prop))
      const kind = type === checker.getBooleanType() ? "boolean" : scalar.get(type.flags)
      fields.push(node(kind ?? "reserved", prop.name))
    }
    const result = node("options", open ? "open" : "closed", ...fields)
    optionShapes.set(t, result)
    return result
  }

  // Restrict negative facts to an independent string index constraint.
  // Arrays always have length: number. A self-referential bound is open.
  function excludesArray(s, t) {
    if (!(t.flags & F.TypeParameter) || s.typeParameters?.length !== 1 || s.typeParameters[0] !== t) return false
    const decl = s.getDeclaration()?.typeParameters?.[0]
    if (!decl?.constraint) return false
    const mentions = n => ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === t.symbol || ts.forEachChild(n, mentions)
    if (mentions(decl.constraint)) return false
    const bound = checker.getBaseConstraintOfType(t)
    const index = bound && !bound.isUnion() && checker.getIndexTypeOfType(bound, ts.IndexKind.String)
    return !!index && !checker.isTypeAssignableTo(checker.getNumberType(), index) &&
      !checker.isTypeAssignableTo(checker.createArrayType(checker.getStringType()), bound)
  }

  let comparisons = 2048
  function parameter(s, index, param) {
    const formal = typeOf(param)
    const rest = param.valueDeclaration?.dotDotDotToken && checker.isArrayType(formal)
    const t = rest ? checker.getTypeArguments(formal)[0] : formal
    const closed = !s.typeParameters?.length
    const checks = []
    const add = (kind, text) => checks.push(node(kind, text))
    if (excludesArray(s, t)) add("rejectArray")
    // Object-only overloads may be generic internally. A scalar which has
    // no common keys with any branch cannot satisfy even a weak options bag.
    const parts = choices(checker.getNonNullableType(t))
    if (parts.length && parts.length <= 12 && s.typeParameters?.length &&
        parts.every(v => (v.flags & (F.Object | F.Intersection)) && !checker.getIndexInfosOfType(v).length)) {
      const keys = parts.map(v => checker.getPropertiesOfType(v))
      if (keys.every(fields => fields.length && fields.length < 128)) {
        for (const [name, value] of [["string",checker.getStringType()],["number",checker.getNumberType()],
          ["boolean",checker.getBooleanType()]]) {
          if (keys.every(fields => fields.every(k => !checker.getPropertyOfType(value,k.name))) &&
              !checker.isTypeAssignableTo(value, t)) add("rejectScalar",name)
        }
      }
    }
    if (closed || s.typeParameters.every(p => p.getDefault()) && s.getReturnType().flags === F.Void) {
      for (const arm of choices(t).slice(0, 256)) {
        const row = options(arm)
        if (row) checks.push(row)
        if (arm.flags & F.NumberLiteral) add("numberValue", arm.value)
        else if (arm.flags & F.StringLiteral) add("stringValue", arm.value)
        else if (scalar.has(arm.flags)) add("scalar", scalar.get(arm.flags))
      }
    }
    if (closed) {
      const defined = checker.getNonNullableType(t)
      const callbacks = defined.getCallSignatures()
      const plainCallback = callbacks.length === 1 && !callbacks[0].thisParameter && !callbacks[0].typeParameters?.length &&
        !defined.getConstructSignatures().length && !defined.getProperties().length && !checker.getIndexInfosOfType(defined).length
      if (plainCallback && callbacks[0].getReturnType().flags === F.Void) add("voidCallback")
      for (const arm of choices(t).slice(0, 256)) {
        if (origin(arm)) add("from", origin(arm))
        if (isApplication(arm)) for (const source of applications.get(arm.target) ?? []) {
          if (comparisons-- <= 0) break
          if (source !== arm && checker.isTypeAssignableTo(source, arm)) add("from", origin(source))
        }
        if (fn && arm.flags & F.Object && !arm.getCallSignatures().length &&
            arm.getProperties().length && comparisons-- > 0 && checker.isTypeAssignableTo(fn, arm)) add("acceptFunction")
        if (arm.isIntersection()) {
          for (const part of arm.types) for (const base of choices(part)) {
            if (origin(base) && comparisons-- > 0 && checker.isTypeAssignableTo(base, arm)) add("from", origin(base))
          }
        }
      }
      if (checker.isArrayType(t)) {
        for (const item of choices(checker.getTypeArguments(t)[0])) {
          if (origin(item)) add("fromElement", origin(item))
        }
      }
      if (plainCallback && !callbacks[0].getParameters().length) {
        const expected = callbacks[0].getReturnType()
        for (const source of applications.get(expected.target) ?? []) {
          if (comparisons-- <= 0) break
          if (checker.isTypeAssignableTo(source, expected)) add("fromGetter", origin(source))
        }
      }
    }
    // An omitted argument must not participate in this transfer. For a
    // single supplied argument, F<T, U> -> F<T, U> can preserve its source.
    if (!index && s.typeParameters?.length && isApplication(t) &&
        s.typeParameters.every(p => !p.getConstraint())) {
      const args = checker.getTypeArguments(t)
      const path = exported.get(t.target.symbol)
      if (s.typeParameters.every(p => args.filter(a => p === a).length === 1)) {
        for (const source of applications.get(t.target) ?? []) {
          if (comparisons-- <= 0) break
          const actual = checker.getTypeArguments(source)
          if (actual.length === args.length && args.every((p, j) => s.typeParameters.includes(p) || p === actual[j])) {
            if (s.getReturnType() === t) add("sameApplication", origin(source))
            else if (path && args.length <= 16) {
              // Transfer parameters to a different result type. For opaque
              // arguments a later TS query can recover a slot by position
              // from the original public type, without synthesizing source.
              const slots = s.typeParameters.map(p=>{
                const slot = args.indexOf(p)
                const kind = scalar.get(actual[slot].flags)
                const fact = kind ? node(kind) : node("slot",path,node("position",slot),node("arity",args.length))
                return node("bind",p.symbol.name,fact)
              })
              checks.push(node("inferFrom",origin(source),...slots))
            }
          }
        }
      }
    }
    if (t.flags & F.TypeParameter) {
      const constraint = checker.getBaseConstraintOfType(t)
      if (constraint && origin(constraint)) add("bound", origin(constraint))
    }
    return checks.length ? node("argument", index, ...checks) : undefined
  }

  // Keep large libraries bounded. Missing facts simply leave the original
  // declaration expression for ordinary evaluation.
  let budget = 32768
  for (const { calls, signatures } of entries) {
    for (const [i, sig] of signatures.entries()) {
      const s = calls[i]
      if (sig[0] !== "signature" || s.thisParameter) continue
      const key = sig[5]?.[0] === "fixed" ? origin(s.getReturnType()) : undefined
      const checks = []
      for (const [j, p] of s.getParameters().entries()) {
        if (budget <= 0) break
        const proof = parameter(s, j, p)
        if (!proof) continue
        budget -= proof.slice(2).reduce((cost, x) => cost + x.length, 1)
        if (budget >= 0) checks.push(proof)
      }
      if (key || checks.length) {
        if (sig.length === 5) sig.push(node("missing"))
        sig.push(node("checks", key ?? "", ...checks))
      }
    }
  }
}
