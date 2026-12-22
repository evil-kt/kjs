// Sensitivity check only. Never change Vue or the production projector.
// Remap non-identifier member names in a virtual TypeScript type, preserving
// each property and its modifiers. Report the first view, not runtime support.
export function keyCases(cases, checkedFile) {
  const selected = cases.filter(c=>c.scope==="type" && c.diagnosis.startsWith("Cannot project non-identifier"))
  const code = ['import type * as V from "vue"', ...selected.map((c,i)=>"type Original"+i+" = "+c.expr)]
  const {checker,file}=checkedFile(code.join("\n"))
  const aliases = new Map()
  const groups = file.statements.slice(1).map(s=>{
    const props = checker.getPropertiesOfType(checker.getTypeAtLocation(s)).map(p=>p.getName())
    for(const key of props) {
      if (!/^[A-Za-z_]\w*$/.test(key) && !key.startsWith("__@") && !aliases.has(key)) {
        aliases.set(key,"__property_"+aliases.size)
      }
    }
    return props.map(key=>aliases.get(key)??key).sort()
  })
  code.push("type Alias = { "+[...aliases].map(([key,replacement])=>JSON.stringify(key)+": "+JSON.stringify(replacement)).join("; ")+" }")
  code.push("type Remap<T> = { [K in keyof T as K extends keyof Alias ? Alias[K] : K]: T[K] }")
  const samples = selected.map((s,i)=>({name:s.name,scope:"remap",fn:"renamed"+i,args:[],expr:"Remap<Original"+i+">"}))
  for(const c of samples) code.push("export declare function "+c.fn+"(): "+c.expr)
  const header = code.join("\n")
  const after=checkedFile(header)
  for(const [i,s] of after.file.statements.slice(-samples.length).entries()){
    const actual = after.checker.getPropertiesOfType(after.checker.getTypeAtLocation(s.type)).map(p=>p.getName()).sort()
    if (actual.join("|")!==groups[i].join("|")) throw Error("Remap lost properties in "+samples[i].name)
  }
  return {samples, header}
}
