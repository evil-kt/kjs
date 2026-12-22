import { compareMigration } from "./migration.mjs"
import assert from "node:assert/strict"
import { readFileSync,writeFileSync } from "node:fs"
import { join,resolve } from "node:path"

const dir=import.meta.dirname
const root=resolve(dir,"../..")
const work=join(root,".kjs/vue-study")
const read=file=>readFileSync(file,"utf8")
const json=name=>JSON.parse(read(join(work,name+".json")))
const save=(name,data)=>writeFileSync(join(dir,name),data)
const { entries,vue,ts,extras }=json("catalog")
const version=JSON.parse(read(join(root,"package.json"))).version
const types=json("types"), calls=json("calls"), main=calls.filter(c=>c.scope==="call")
const typeSample=types.filter(c=>c.scope==="type"), publicTypes=json("publicTypes")
const fir=json("survey"), strict=json("strict"), detached=json("detached"), accepted=json("accepted")
const remap=json("remap")
const archive=JSON.parse(read(join(dir,"fallback/index.html")).match(/const study=(.+)\n/)[1])
const previous=new Map(archive.rows.map(x=>[x.name,x]))
const byName=(rows,name)=>rows.find(r=>r.name===name)
const count=(rows,key)=>Object.fromEntries(Object.entries(Object.groupBy(rows,key)).map(([k,v])=>[k,v.length]))
const labels={ local:"JVM 直接", partial:"JVM 部分", prepared:"预计算", localDynamic:"离线含 dynamic", ts:"TS 投影", dynamic:"含 dynamic", unsupported:"无法投影", lost:"入参信息丢失",
  projection:"本地投影失败", value:"值绑定", missing:"无 TS 声明" }
const parts={ local:"本地求值成功",partial:"保留公开类型名，按需展开成员",prepared:"命中固定返回值",localDynamic:"无需调用 TS，结果中含 dynamic",ts:"回退 TS 后得到类型",dynamic:"结果或其字段含 dynamic",
  projection:"已检查实参，声明中的根类型无法投影",unsupported:"TS 有结果，kjs 无法产生根视图",lost:"传回 TS 的参数丢失类型信息",value:"按 Kotlin 外部值声明绑定",missing:"仅出现在浏览器运行时导出表" }
const macros=new Set(["defineProps","defineEmits","defineExpose","defineOptions","defineSlots","defineModel","withDefaults"])
const render=([kind,name,...children])=>{
  switch(kind){
    case "function":return "("+children.slice(0,-1).map(render).join(", ")+") => "+render(children.at(-1))
    case "lambda":return "λ("+name+")"
    case "array":return render(children[0])+"[]"
    case "list":return "["+children.map(render).join(", ")+"]"
    case "text":return JSON.stringify(name)
    case "bool":case "numeric":return name
    case "record":return "{"+children.map(([,key,child])=>key+": "+render(child)).join(", ")+"}"
    case "from":return name+"("+children.map(render).join(", ")+")"
    case "fixture":return children[0][1]
    default:return kind
  }
}
function rawStatus(x){
  if(x.raw==="dynamic")return "localDynamic"
  if(x.raw!=="unsupported")return x.raw
  return x.oracle==="local"?"ts":x.oracle==="dynamic"?"dynamic":"unsupported"
}
function functionStatus(x){
  if (x.actual==="invalid") return x.reason.startsWith("Cannot project")?"projection":"lost"
  if(x.actual==="dynamic")return "localDynamic"
  if(x.actual!=="unsupported")return x.actual
  return x.oracle==="local"?"ts":x.oracle==="dynamic"?"dynamic":x.diagnosis.startsWith("TS")?"lost":"unsupported"
}
// First-phase callback context and final return can take different routes.
// Trust the actual compiler trace. A dynamic result alone says nothing about
// whether the checker was invoked.
function classify(real){
  const remote = real.reasons.length > 0
  if(real.errors.length){
    if(!remote && real.routes.includes("projection"))return "projection"
    assert.ok(remote,"unexpected local rejection "+real.name)
    return real.errors.some(e=>/^TS\d+/.test(e))?"lost":"unsupported"
  }
  if(real.routes.includes("dynamic"))return remote?"dynamic":"localDynamic"
  if(remote)return "ts"
  assert.ok(real.routes.length && real.routes.every(x=>x==="prepared"||x==="local"),real.name)
  return real.routes.includes("prepared")?"prepared":"local"
}
function compareViews(name,local,checker,diagnosis){
  if (local===checker) return ""
  const delayed = s=>s.replaceAll(":pending",":vardeferred").replace(/:var\{value:var(?:number|string|boolean)\}/g,":vardeferred")
  if (delayed(local)===checker && checker.includes("deferred")) return "两条路径展开子成员的时机不同。请对照首层视图。"
  if (name==="CustomRefFactory" && checker.includes("deferred") && local.includes("get:varfunction"))
    return "JVM 已展开工厂的返回对象，TS 对照保留访问地址。"
  if (name==="MethodOptions" && local.replaceAll("callable","deferred")===checker)
    return "索引值 Function 在 JVM 使用函数类型，在 TS 路径保留延迟对象。"
  assert.ok(name==="InputTypeHTMLAttribute" && local==="string" && !checker,"unexpected view difference "+name+" "+local+" / "+checker)
  return "JVM 投影为 String。TS 路径的投影器报告 “"+diagnosis+"”。"
}
function tags(row){
  return [row.value&&!row.browser?"浏览器未导出":"",macros.has(row.name)?"SFC 宏":"",row.value&&row.type?"类型兼值":""].filter(Boolean)
}
function reason(s) {
  const reasons = [
    ["unbound type parameter","类型参数没有绑定"],["unconstrained type parameter","缺少类型实参证据"],
    ["merged declaration","声明合并"],["computed property or index signature","计算属性或索引签名"],
    ["open or non-string key set","开放键集或非字符串键"],["accessor or non-record member","访问器或特殊成员"],
    ["inherited interface","接口继承"],["overloaded member","重载成员"],["optional function parameter","可选函数参数"],
    ["nominal type","名义类型"],["non-identifier key","非标识符键"],["function compatibility","函数兼容性"],
    ["expected finite record","无法确定有限记录"],["unbound infer","复杂 infer"],["recursive reference","递归引用"],
    ["heterogeneous union","异构联合"],["open template","开放模板"]
  ]
  return reasons.find(([prefix])=>s.startsWith(prefix))?.[1] ?? s
}
const trace = read(join(work,"survey.tsv")).trim().split("\n").map(l=>l.split("\t"))
const details = []
const typeRows=[], apiRows=[], valueRows=[]
for(const entry of entries){
  const {name,source,location,browser}=entry
  const common={name,browser,source:source+":"+location, package:source.split("/").slice(0,source.startsWith("@")?2:1).join("/"),tags:tags(entry)}
  let api,type,value
  if(entry.calls){
    const c=byName(main,name), real=byName(fir,name)
    assert.ok(c && real,name)
    const status=classify(real)
    assert.ok(!c.diagnosis.startsWith("TS"),"invalid primary witness "+name)
    const remote=real.reasons.length>0
    assert.equal(remote,trace.some(e=>e[0]==="resolve"&&e[2]===c.fn&&(e[1]==="typescript"||e[1]==="dynamic"&&!!e[6])),name)
    let mismatch=""
    const offline=!remote && real.errors.length===0
    if(offline){
      assert.equal(status==="localDynamic"?"dynamic":status,c.actual,name)
      mismatch=compareViews(name,c.view,c.tsView,c.diagnosis)
    }
    assert.equal(!!byName(detached,name),offline,name)
    const diagnostic = real.errors.join("\n")
    const variants = calls.filter(r=>r.name===name&&r.scope!=="call").map(r=>({
      expr:name+"("+r.args.map(render).join(", ")+")",status:functionStatus(r), context:r.args.some(t=>t[0]==="lambda")
    }))
    api={...common, status, overloads:entry.calls, signatures:entry.signatures, expr:name+"("+c.args.map(render).join(", ")+")",
      code:real.invocation, fixed:c.fixed, raw:c.raw, route:real.routes.join("/"), rawReason:c.rawReason,
      reason:remote?reason(real.reasons[0]):parts[status],
      detail:real.reasons.join(" / "), view:c.view||c.tsView||"", diagnostic, variants,
      mismatch,tsView:mismatch?c.tsView:"",remote,offline,
      strict:byName(strict,name)?.errors.length===0,strictIssue:byName(strict,name)?.errors[0],
      phase:byName(accepted,name)?"同批 KLIB":"FIR 未通过",
      input:c.fixture?"TS 参数样本":c.chained?"链式输入":"普通输入"}
    if(status==="lost") api.view=""
    const before=previous.get(name)
    if(before){
      api.history=before.initial
      api.experiment=archive.groups[before.kind].label
      api.recovered=before.stage>0
    }
    if(c.fixture)api.tags.push("TS 参数样本")
    if(/pending|deferred/.test(api.view))api.tags.push("按需展开")
    apiRows.push(api)
  }
  if(entry.type){
    const original=byName(typeSample,name)
    const sample=byName(publicTypes,name)
    assert.equal(sample.expr,original.expr,name)
    assert.equal(sample.tsView,original.tsView,name)
    const recovered=sample.raw!==original.raw
    if(recovered){
      assert.equal(original.raw,"unsupported",name)
      assert.ok(sample.rawType.includes("pending")||name==="ModelRef"&&sample.rawType.includes("value:"),name)
    }else assert.equal(sample.rawType,original.rawType,name)
    const status=recovered&&sample.raw==="local"?"partial":rawStatus(sample)
    const view=sample.raw==="unsupported"?sample.tsView:sample.rawType
    const aliases=byName(remap,name)
    const variants=types.filter(x=>x.name===name&&x.scope!=="type").map(v=>({expr:v.expr,status:rawStatus(v)}))
    const special = recovered&&name==="ModelRef"?"保留具名属性与原声明身份，未投影交叉类型中的元组。":
      status==="local" ? compareViews(name,sample.rawType,sample.tsView,sample.diagnosis) :
      recovered?"公开类型名允许延迟求值。pending 表示访问时才请求该成员，当前只验证了首层投影。":""
    type={...common,tags:tags(entry),status,raw:sample.raw,expr:sample.expr,variants,view,
      kind:entry.kind,params:entry.params,dual:entry.value,reason:sample.raw==="unsupported"?reason(sample.rawReason):parts[status],
      detail:sample.raw==="unsupported"?sample.rawReason:"", diagnostic:sample.diagnosis||"",
      remap:aliases?.oracle==="local"?"可生成目录":aliases?.oracle==="dynamic"?"仍含 dynamic":"",
      importOnly:labels[rawStatus(original)],mismatch:special,tsView:special?sample.tsView:""}
    if(view==="{}")type.tags.push("空接口")
    if(/pending|deferred/.test(view))type.tags.push("按需展开")
    if(special&&!recovered)type.tags.push("Checker 投影差异")
    if(!entry.value&&entry.stub)type.tags.push("误生成为值")
    typeRows.push(type)
  }
  if(entry.value&&!entry.calls){
    value={...common,tags:tags(entry),status:entry.stub==="dynamic"?"dynamic":"value",view:entry.stub,
      expr:"external val "+name+": "+entry.stub,reason:entry.ctor?"含构造签名，未测 new":"非调用值",kind:entry.kind}
    valueRows.push(value)
  }
  details.push({name,source:common.source,kind:entry.kind,browser,api,type,value})
}
const extraRows=extras.map(name=>({name,source:"vue.runtime.esm-bundler.js",browser:true,package:"vue",status:"missing",reason:parts.missing,tags:[]}))
const stats=rows=>count(rows,x=>x.status)
assert.equal(new Set(entries.map(x=>x.name)).size,entries.length)
assert.equal(entries.filter(r=>r.value).length+entries.filter(r=>!r.value&&r.type).length,entries.length)
assert.equal(apiRows.length,fir.length)
assert.equal(typeRows.length,typeSample.length)
assert.equal(detached.length,apiRows.filter(x=>x.offline).length)
assert.equal(detached.filter(d=>d.errors.length>0).length,0)
assert.equal(accepted.length,fir.filter(x=>!x.errors.length).length)
assert.equal(read(join(work,"accepted.log")),"","Single-pass KLIB compilation failed")
assert.ok(!read(join(work,"detached.tsv")).split("\n").some(l=>l.match(/\t(typescript|expand|member|plan|failure)\t/) ||
  l.split("\t")[1]==="dynamic" && l.split("\t")[6]))
for (const name of ["ref","reactive","computed","watch","toValue","toRef","toRefs","unref","shallowRef","shallowReactive"]) {
  const entry=byName(apiRows,name)
  assert.ok(entry.status==="local" && entry.strict,name)
}
const totals={
  previous:apiRows.filter(t=>t.history).length,
  recovered:apiRows.filter(t=>t.history&&t.offline).length,
  api:stats(apiRows),types:stats(typeRows),values:stats(valueRows),
  offline:detached.length,strict:strict.filter(x=>!x.errors.length).length,accepted:accepted.length,
  typed:apiRows.filter(r=>r.offline&&r.status!=="localDynamic").length,
  remote:apiRows.filter(r=>r.remote).length,
  empty:typeRows.filter(x=>x.status==="local"&&x.view==="{}").length,
  partial:apiRows.filter(r=>r.offline&&r.tags.includes("按需展开")).length,
  importOnly:stats(typeSample.map(x=>({status:rawStatus(x)}))),
  requests:new Set(trace.filter(e=>e[0]==="resolve"&&e[2].startsWith("vue.")&&(e[1]==="typescript"||e[1]==="dynamic"&&e[6])).map(e=>e[3])).size
}
const migration=compareMigration({vue,ts},fir,calls,detached)
for (const api of apiRows) {
  const changes=migration.changes.filter(c=>c.name===api.name).map(c=>c.field)
  api.migration=changes.length ? "变化项 " + changes.join(", ") : "与 0.16 一致"
}
const report={version,vue,ts,labels,parts,apiRows,typeRows,valueRows,extraRows,totals,migration}
const data=JSON.stringify(report).replaceAll("<","\\u003c")
save("vue.html",read(join(dir,"template.html")).replace("/*DATA*/",()=>data))
const columns=["导出名","TS 声明位置","TS 类型分类","浏览器导出","函数签名数","Kotlin 函数路线","纯 JVM 运算","固定返回存在","调用输入","Kotlin 调用示例","回退首因","FIR 诊断","KLIB","类型路线","类型实参","类型求值首因","类型投影错误","改键名对照","非调用值的 Kotlin 视图","发出 TS 调用","严格模式","仅导入类型对照","与 0.16 对照","备注"]
const rows=details.map(({name,source,kind,browser,api,type,value})=>[
  name,source,kind,browser?"是":"否",api?.overloads,labels[api?.status],api?.raw,api?api.fixed?"是":"否":"",api?.expr,
  api?.code,api?.detail,api?.diagnostic,api?.phase,labels[type?.status],type?.expr,type?.detail,type?.diagnostic,type?.remap,value?.view,
  api?api.remote?"是":"否":"",api?api.strict?"通过":api.strictIssue??"未测":"",type?.importOnly,api?.migration,(api??type??value).tags.join("、")])
for(const e of extraRows)rows.push([e.name,e.source,"无 TS 声明","是",...Array(columns.length-4).fill("")])
const csv=v=>'"'+String(v??"").replaceAll('"','""').replace(/[\r\n]+/g,' ')+'"'
save("vue.csv","\ufeff"+[columns,...rows].map(row=>row.map(csv).join(",")).join("\r\n")+"\r\n")
const counts={api:stats(apiRows),browserAPI:stats(apiRows.filter(x=>x.browser)),type:stats(typeRows),typeOnly:stats(typeRows.filter(e=>!e.dual)),
  other:stats(valueRows),runtimeExtra:extras.length,strict:strict.filter(r=>!r.errors.length).length,detached:detached.length,
  withoutFixed:count(apiRows,r=>r.raw),functionsWithFixed:apiRows.filter(r=>r.fixed).length,
  reason:count(apiRows.filter(x=>x.detail),x=>x.reason),remap:count(typeRows.filter(x=>x.remap),x=>x.remap)}
console.log(counts,totals)
