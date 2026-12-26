import ts from "typescript"
import { symbolSpaces } from "./symbols.mjs"

// Read only signatures of symbols that actually have Kotlin bindings.
export function callHints(checker,exported,kotlin) {
  const {symbol,value}=symbolSpaces(checker,exported)
  if (!value) return []
  const declaration=symbol.valueDeclaration ?? symbol.declarations?.[0]
  if (!declaration) return []
  const type=checker.getTypeOfSymbolAtLocation(symbol,declaration)
  const text=t=>checker.typeToString(t,declaration,ts.TypeFormatFlags.NoTruncation)
  const docs=it=>ts.displayPartsToString(it.getDocumentationComment(checker))
  function literals(t,depth=0) {
    if (!t || depth>4) return []
    if (t.isStringLiteral()) return [t.value]
    if (t.isUnion()) return t.types.flatMap(v=>literals(v,depth+1))
    if (checker.isArrayType(t)) return literals(checker.getTypeArguments(t)[0],depth+1)
    if (t.isTypeParameter()) return literals(checker.getBaseConstraintOfType(t),depth+1)
    return []
  }
  return type.getCallSignatures().map(signature=>{
    const parameters=signature.getParameters().map(parameter=>{
      const decl=parameter.valueDeclaration ?? declaration
      const raw=checker.getTypeOfSymbolAtLocation(parameter,decl)
      const type=checker.getNonNullableType(raw)
      const callback=type.getCallSignatures()[0]
      const keys=[...new Set(literals(type))]
      return {name:parameter.name, type:text(raw), optional:!!(decl.questionToken || decl.initializer || parameter.flags & ts.SymbolFlags.Optional),
        rest:!!decl.dotDotDotToken, keys, array:checker.isArrayType(type),
        callback:callback?.getParameters().map(p=>({name:p.name,type:text(checker.getTypeOfSymbolAtLocation(p,p.valueDeclaration??decl))}))}
    })
    return {kotlin, signature:exported.name+checker.signatureToString(signature,declaration,ts.TypeFormatFlags.NoTruncation),
      documentation:docs(signature)||docs(symbol),parameters}
  })
}
