// Read only the declaration program. There are no Kotlin expressions, survey
// results or expected answers on this side of the experiment.
import ts from "typescript"
import { node as n } from "../../../tool/type-ir.mjs"
const F=ts.TypeFlags
const no=n("none")
export function facts({program,api,plan,project,projected,compiler}){
  const checker=program.getTypeChecker(),file=program.getSourceFile(api)
  const exports=checker.getExportsOfModule(checker.getSymbolAtLocation(file))
  const type=s=>checker.getTypeOfSymbolAtLocation(s,file)
  const symbols=new Map()
  for(const e of exports) {
    if(e.declarations?.some(ts.isNamespaceExport)) {
      const mod=checker.getAliasedSymbol(e)
      for(const m of checker.getExportsOfModule(mod)) symbols.set(e.name+"."+m.name,m)
    } else symbols.set(e.name,e)
  }
  const defs=plan.slice(3).flatMap(binding=>{
    const key=binding[1],sym=symbols.get(key)
    if(!sym)return []
    const sigs=type(sym).getCallSignatures()
    if(!sigs.length || sigs.length!==binding.length-2)return []
    return [{key,binding,sigs,access:key.split(".").map(s=>"["+JSON.stringify(s)+"]").join("")}]
  })
  function convert(t,origin,why=false){
    try {
      return projected(project(checker,t,compiler.rows,origin,{lazy:true}),compiler.rows)
    } catch(e) {
      if(!/^Cannot project |^Excessively deep/.test(e.message))throw e
      return why?n("blocked",e.message):no
    }
  }
  // ReturnType<typeof fn> names the last overload. Only share it when the
  // checker object is identical across all signatures including a closed one.
  function closed({sigs,access,binding}){
    if(binding[2][5]?.[0]==="fixed")return n("proof","existing")
    if(!sigs.some(s=>!s.typeParameters?.length))return no
    const origin="__input<ReturnType<(typeof api)"+access+">>()"
    const trial=convert(sigs[0].getReturnType(),origin,true)
    // Negative result only. The enclosing call must still pass argument
    // validation before reporting that projection is impossible.
    if (sigs.length===1 && trial[0]==="blocked")return trial
    const same=sigs.every(s=>s.getReturnType()===sigs[0].getReturnType())
    if(same) {
      const t=sigs[0].getReturnType()
      if(sigs.length===1) {
        // Keep the original exclusion of actual discriminated unions.
        const rest=checker.getNonNullableType(t)
        if(t.isUnion() && rest.isUnion())return no
        if(!t.isUnion()&&!checker.isArrayType(t))return no
        if(checker.isArrayType(rest)&&checker.getTypeArguments(rest)[0].isUnion())return no
      }
      const result=trial
      if(result[0]==="blocked")return no
      if(result!==no) return n("proof",sigs.length>1?"sameResult":"closed",result)
    }
    const zero=sigs.filter(s=>s.minArgumentCount===0)
    if(sigs.length>1&&zero.length===1&&!zero[0].typeParameters?.length&&!zero[0].thisParameter) {
      // Used only as a type witness for a future delayed member. The result
      // is read directly from the signature; no call is issued or evaluated.
      const result=convert(zero[0].getReturnType(),"api"+access+"()")
      if(result!==no)return n("proof","zero",result)
    }
    return no
  }
  // These are declaration identities, not an assignability matrix over the
  // survey. A structural object with the same member names is not an origin.
  const origins=new Map()
  for(const d of defs){
    const view=d.binding[2][5]?.[2]
    if(d.sigs.length!==1||view?.[0]!=="record")continue
    const rt=d.sigs[0].getReturnType()
    const existing=origins.get(rt)??n("oneOf")
    if(view[1]&&compiler.rows.get(view[1])?.origin)existing.push(n("origin",view[1]))
    else if(!view[1]&&view.slice(2).some(f=>f[2]?.[0]==="deferred"))existing.push(n("compareRow","",view))
    if(existing.length>2)origins.set(rt,existing)
  }
  // A sufficient, shallow record test. Unobserved option fields must all be
  // optional; a field we do see must have an independently closed scalar type.
  function bag(t){
    if(!(t.flags & (F.Object|F.Intersection))||t.getConstructSignatures().length||t.getCallSignatures().length||
        checker.isArrayType(t))return no
    const all=checker.getPropertiesOfType(t)
    if(all.length>256||all.some(k=>!(k.flags & ts.SymbolFlags.Optional)))return no
    // Internal unique-symbol names carry process-local suffixes. None of
    // these optional keys can occur in a finite Kotlin string-key record.
    const keys=all.filter(k=>!k.name.startsWith("__@"))
    const index=checker.getIndexInfosOfType(t)
    if(index.some(i=>!(i.type.flags & (F.Unknown|F.Any))))return n("emptyBag")
    const values=keys.flatMap(k=>{
      const field=checker.getNonNullableType(type(k))
      if(field===checker.getStringType())return [n("string",k.name)]
      if(field===checker.getNumberType())return [n("number",k.name)]
      if(field===checker.getBooleanType())return [n("boolean",k.name)]
      return []
    })
    const acceptsOther=index.some(x=>x.keyType.flags===F.String) && index.every(x=>x.type.flags & (F.Any|F.Unknown))
    return n("bag",acceptsOther?"open":"",...values,...keys.filter(k=>!values.some(v=>v[1]===k.name)).map(k=>n("notChecked",k.name)))
  }
  const choices=t=>t.isUnion()?t.types:[t]
  const sources=t=>choices(t).flatMap(v=>origins.get(v)?.slice(2)??[])
  function describe(s,p,i){
    const formal=type(p)
    const rest=p.valueDeclaration?.dotDotDotToken && checker.isArrayType(formal)
    const item=rest?checker.getTypeArguments(formal)[0]:formal
    const proofs=[]
    const noGenerics=!s.typeParameters?.length
    // A closed string index signature must admit the array's numeric
    // length property. Do not exclude index types accepting number or any.
    if (item.flags & F.TypeParameter && s.typeParameters?.length===1 && s.typeParameters[0]===item) {
      const bound=checker.getBaseConstraintOfType(item)
      const idx=bound&&!bound.isUnion()&&checker.getIndexTypeOfType(bound,ts.IndexKind.String)
      if (idx && !checker.isTypeAssignableTo(checker.getNumberType(),idx) &&
          !checker.isTypeAssignableTo(checker.createArrayType(checker.getStringType()),bound))
        proofs.push(n("rejectArray"))
    }
    if(noGenerics||s.typeParameters.every(t=>t.getDefault())&&s.getReturnType().flags===F.Void){
      for(const part of choices(item)){
        const row=bag(part)
        if(row!==no)proofs.push(row)
        if(part.flags & F.NumberLiteral)proofs.push(n("numberValue",part.value))
        if(part.flags & F.StringLiteral)proofs.push(n("stringValue",part.value))
        if(part.flags===F.String || part.flags===F.Number)proofs.push(n("scalar",part.flags===F.String?"string":"number"))
      }
    }
    if(noGenerics) {
      const defined=checker.getNonNullableType(item)
      const signatures=defined.getCallSignatures()
      if(signatures.length===1 && !signatures[0].thisParameter && !signatures[0].typeParameters?.length &&
          !defined.getConstructSignatures().length && defined.getProperties().length===0 &&
          !checker.getIndexInfosOfType(defined).length && signatures[0].getReturnType().flags===F.Void)
        proofs.push(n("voidCallback"))
      proofs.push(...sources(item))
      if(checker.isArrayType(item))proofs.push(n("arrayOf","",...sources(checker.getTypeArguments(item)[0])))
      for(const target of choices(item))if(target.isIntersection()){
        // A producer may match one branch and add only optional annotations.
        // Test only producers sharing that exact branch, never arbitrary pairs.
        for(const part of target.types)for(const arm of choices(part)){
          const origin=origins.get(arm)
          if(origin&&checker.isTypeAssignableTo(arm,target)) proofs.push(n("augmented","",origin))
        }
      }
      if(signatures.length===1&&signatures[0].getParameters().length===0&&
          !defined.getProperties().length&&!defined.getConstructSignatures().length){
        const target=signatures[0].getReturnType()
        if (target.target && target.target!==target) {
          for(const [from,key] of origins) if (from.target===target.target&&checker.isTypeAssignableTo(from,target))
            proofs.push(n("returns","",key))
        }
      }
    }
    if(i===0 && s.typeParameters?.length && s.getReturnType()===item){
      // The same application on both sides, e.g. F<T,U> -> F<T,U>.
      if(item.target && item.target!==item && s.typeParameters.every(tp=>!tp.getConstraint())){
        const pattern=checker.getTypeArguments(item)
        if(s.typeParameters.every(tp=>pattern.filter(p=>p===tp).length===1)) {
          for(const [from,key]of origins)if(from.target===item.target) {
            const args=checker.getTypeArguments(from)
            if(args.length===pattern.length && pattern.every((p,j)=>s.typeParameters.includes(p)||p===args[j]))
              proofs.push(n("sameApplication","",key))
          }
        }
      } else if (item.flags & F.TypeParameter) {
        const bound=checker.getBaseConstraintOfType(item)
        if(bound&&origins.has(bound))proofs.push(n("bounded","",origins.get(bound)))
      }
    }
    return n("facts","",...proofs)
  }
  return defs.map(d=>n("binding","$audit."+d.key,n("metadata","",closed(d),...d.sigs.map(s=>
    n("parameters",s.minArgumentCount,...s.getParameters().map((p,i)=>describe(s,p,i)))))))
}
