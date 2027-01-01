import ts from "typescript"

// Resolve the declaration that owns a literal key. A string's inferred
// literal type alone is never evidence that it names a Kotlin property.
export function propertyKeys(program, checker, names, property) {
  function context(declaration, args=[]) {
    const locals = new Map()
    for (const [index,param] of (declaration.typeParameters ?? []).entries())
      if (args[index]) locals.set(checker.getSymbolAtLocation(param.name),args[index])
    return locals
  }
  function resolve(type, bindings) {
    if (ts.isParenthesizedTypeNode(type)) return resolve(type.type,bindings)
    if (ts.isTypeReferenceNode(type)) {
      const symbol = checker.getSymbolAtLocation(type.typeName)
      if (bindings.has(symbol)) return bindings.get(symbol)
    }
    return checker.getTypeFromTypeNode(type)
  }
  function container(type, bindings, seen=new Set()) {
    if (!type || seen.has(type) || seen.size>=12) return
    seen.add(type)
    if (ts.isParenthesizedTypeNode(type)) return container(type.type,bindings,seen)
    if (ts.isIntersectionTypeNode(type)) {
      const rest=type.types.filter(t=>t.kind!==ts.SyntaxKind.StringKeyword)
      if (rest.length===1) return container(rest[0],bindings,seen)
    }
    if (ts.isTypeOperatorNode(type) && type.operator===ts.SyntaxKind.KeyOfKeyword)
      return resolve(type.type,bindings)
    if (!ts.isTypeReferenceNode(type)) return
    let symbol = checker.getSymbolAtLocation(type.typeName)
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol=checker.getAliasedSymbol(symbol)
    const decl=symbol?.declarations?.length===1 && symbol.declarations[0]
    if (!decl) return
    if (ts.isTypeParameterDeclaration(decl)) return container(decl.constraint,bindings,seen)
    if (ts.isTypeAliasDeclaration(decl)) {
      const args=type.typeArguments?.map(t=>resolve(t,bindings))
      return container(decl.type,context(decl,args),seen)
    }
  }
  function literals(type,owner) {
    if (!owner) return
    if (ts.isParenthesizedTypeNode(type)) return literals(type.type,owner)
    if (ts.isUnionTypeNode(type)) {
      for (const t of type.types) literals(t,owner)
    } else if (ts.isLiteralTypeNode(type) && ts.isStringLiteralLike(type.literal)) property(owner,type.literal)
  }
  function call(n) {
    const signature=checker.getResolvedSignature(n)
    const decl=signature?.getDeclaration()
    if (!decl) return
    const args=checker.getTypeArgumentsForResolvedSignature(signature)
    const bindings=context(decl,args)
    for (const [i,arg] of (n.typeArguments ?? []).entries())
      literals(arg,container(decl.typeParameters?.[i]?.constraint,bindings))
    const params=decl.parameters.filter(p=>!ts.isIdentifier(p.name) || p.name.text!=="this")
    for (const [i,arg] of (n.arguments ?? []).entries()) {
      if (!ts.isStringLiteralLike(arg) || !params[i] || params[i].dotDotDotToken) continue
      const owner=container(params[i].type,bindings)
      if (owner) property(owner,arg)
    }
  }
  return n=>{
    if (ts.isIndexedAccessTypeNode(n)) {
      literals(n.indexType,checker.getTypeFromTypeNode(n.objectType))
    } else if (ts.isTypeReferenceNode(n) && n.typeArguments?.some(t=>ts.isLiteralTypeNode(t)||ts.isUnionTypeNode(t))) {
      let symbol=checker.getSymbolAtLocation(n.typeName)
      if (symbol?.flags & ts.SymbolFlags.Alias) symbol=checker.getAliasedSymbol(symbol)
      const decl=symbol?.declarations?.length===1 && symbol.declarations[0]
      if (!decl?.typeParameters) return
      // The standard Omit deliberately accepts keyof any. It still names
      // members of its first argument. User-defined aliases keep their bounds.
      if (symbol.name==="Omit" && program.isSourceFileDefaultLibrary(decl.getSourceFile()) && n.typeArguments.length===2)
        return literals(n.typeArguments[1],checker.getTypeFromTypeNode(n.typeArguments[0]))
      const bindings=context(decl,n.typeArguments.map(t=>checker.getTypeFromTypeNode(t)))
      for (const [i,arg] of n.typeArguments.entries()) literals(arg,container(decl.typeParameters[i]?.constraint,bindings))
    } else if ((ts.isCallExpression(n)||ts.isNewExpression(n)) &&
        (n.arguments?.some(a=>ts.isStringLiteralLike(a)&&names.has(a.text)) ||
          n.typeArguments?.some(t=>ts.isLiteralTypeNode(t)||ts.isUnionTypeNode(t)))) {
      call(n)
    } else if (ts.isStringLiteralLike(n) && names.has(n.text)) {
      const parent=n.parent
      if (parent.initializer===n || ((ts.isAsExpression(parent)||ts.isSatisfiesExpression(parent)) && parent.expression===n)) {
        const owner=container(parent.type,new Map())
        if (owner) property(owner,n)
      }
    }
  }
}
