import ts from "typescript"
import { join } from "node:path"
import { read, save, work, api, group } from "./harness.mjs"
import { invalid } from "./controls.mjs"
import { calls } from "../calls.mjs"

function expr([kind,name,...parts]) {
  switch(kind) {
    case "text": return JSON.stringify(name)
    case "numeric": case "bool": return name
    case "null": case "undefined": return kind
    case "record": return "{ "+parts.map(([,k,v])=>JSON.stringify(k)+": "+expr(v)).join(", ")+" }"
    case "list": return "["+parts.map(expr).join(", ")+"]"
    case "array": return "input<"+parts[0][0]+"[]>()"
    case "function": return "(("+parts.slice(0,-1).map((p,i)=>"a"+i+": "+asType(p)).join(", ")+") => ("+expr(parts.at(-1))+"))"
    case "from": return "V."+name+"("+parts.map(expr).join(", ")+")"
    case "fixture": return "sample_"+name+"()"
    case "void": return "void 0"
    default: return "input<"+asType([kind,name,...parts])+">()"
  }
}
function asType([kind,,...parts]){
  if(kind==="function")return "("+parts.slice(0,-1).map((p,i)=>"a"+i+": "+asType(p)).join(", ")+") => "+asType(parts.at(-1))
  if(!["number","string","unknown","boolean","void"].includes(kind))throw Error(kind)
  return kind
}
const main=calls.filter(c=>c.scope==="call").map(c=>({name:c.name,expr:"V."+c.name+"("+c.args.map(expr).join(", ")+")"}))
const all=[...main,...invalid]
const file=join(work,"oracle.ts")
const programText=read(join(work,"inputs.ts")).replace('import type','import')+'\ndeclare function input<T>():T\n'+
  all.map(q=>"const call_"+q.name+" = "+q.expr).join("\n")
save("oracle.ts",programText)
const program=ts.createProgram([file],{...api.context.options,noEmit:true,skipLibCheck:false})
const source=program.getSourceFile(file),checker=program.getTypeChecker()
const diagnostics=[...program.getSyntacticDiagnostics(source),...program.getSemanticDiagnostics(source)]
const nodes=source.statements.filter(ts.isVariableStatement).map(t=>t.declarationList.declarations[0])
const summary=all.map(({name,expr},i)=>{
  const node=nodes[i]
  if(node.name.text!=="call_"+name)throw Error(name)
  const issues=diagnostics.filter(e=>node.getStart()<=e.start&&e.start<node.end)
  const type=checker.getTypeAtLocation(node.initializer)
  const sig=checker.getResolvedSignature(node.initializer)
  const text=t=>checker.typeToString(t,source,ts.TypeFormatFlags.NoTruncation).replaceAll(work,".").slice(0,300)
  const view=type.getNonNullableType()
  const fields=checker.getPropertiesOfType(view)
  const visible=fields.filter(f=>!f.name.startsWith("__@"))
  const loc=sig?.getDeclaration()
  return {name,expr,type:text(type),errors:issues.map(e=>"TS"+e.code+" "+ts.flattenDiagnosticMessageText(e.messageText," ")),
    signature:loc&&loc.getSourceFile().fileName.split("node_modules/").at(-1)+":"+(loc.getSourceFile().getLineAndCharacterOfPosition(loc.getStart()).line+1),
    union:view.isUnion()?view.types.map(text):[],index:checker.getIndexInfosOfType(view).map(j=>text(j.keyType)+" -> "+text(j.type)),
    newable:view.getConstructSignatures().length,callable:view.getCallSignatures().length,visible:visible.length,keys:visible.slice(0,10).map(p=>p.name)}
})
save("oracle.json",summary)
const wrong=summary.filter((q,i)=>i<main.length?!!q.errors.length:!q.errors.length)
console.log("TS signatures",main.length,"controls",invalid.length,"diagnostics",group(summary,q=>q.errors[0]?.split(" ")[0]??"pass"))
if(wrong.length || diagnostics.length!==summary.reduce((n,x)=>n+x.errors.length,0)){
  console.log("Unexpected TS responses",wrong.map(t=>[t.name,t.expr,t.errors[0]?.slice(0,160)]))
  process.exitCode=1
}
