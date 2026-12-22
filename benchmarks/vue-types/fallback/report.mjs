import { readFileSync,writeFileSync } from "node:fs"
import { join } from "node:path"
import assert from "node:assert/strict"
import { groups,notes } from "./notes.mjs"

const root=join(import.meta.dirname,"../../..")
const read=f=>readFileSync(f,"utf8")
const input=(dir,name)=>JSON.parse(read(join(root,".kjs",dir,name+".json")))
const load=k=>input("vue-75",k), base=k=>input("vue-study",k)
const cat=base("catalog"),survey=base("survey"),stock=load("baseline")
const calls=base("calls").filter(t=>t.scope==="call")
const oracle=load("oracle"),observed=load("observed"),proof=load("proof")
const connected=load("connectedControls"),readTests=load("reads")
const fixedProblems=load("experiment").errors, stages=load("stages"), live=load("live")
const probes=load("boundaries"),running=load("smoke"),late=load("expansion")
const macros=new Set(["defineProps","defineEmits","defineExpose","defineOptions","defineSlots","defineModel","withDefaults"])
const one=(rows,n)=>rows.find(t=>t.name===n)
const count=(rows,p)=>rows.filter(p).length
const frequency=(rows,fn)=>Object.fromEntries(Object.entries(Object.groupBy(rows,fn)).map(([k,items])=>[k,items.length]))
const category=t=>t.recovered?(t.stage===1?"policy":t.stage===2?"facts":"origin"):t.blocked?"blocked":"remain"
const variants=load("variants")
const rows=observed.map(t=>{
  const n=t.name,original=one(survey,n),ref=one(oracle,n),local=one(calls,n),info=one(cat.entries,n)
  const explanation=notes.get(n)
  const outcome=original.errors.length?(original.errors.some(e=>/^TS\d+/.test(e))?"lost":"unsupported"):
    original.routes.includes("dynamic")?"dynamic":"typed"
  assert.ok(explanation,n)
  assert.equal(explanation.category,category(t),n+" changed category")
  assert.ok(!ref.errors.length,n+" TS expression invalid")
  assert.ok(!t.recovered||["typed","dynamic"].includes(outcome),n)
  if(t.blocked) {
    assert.equal(outcome,"unsupported")
    assert.match(fixedProblems[n][0],/^cannot project /i)
  }
  const projected=t.recovered?t.phases.at(-1).view:local.tsView
  const tags=[local.fixture?"TS 样本":local.chained?"链式":"普通实参",
    macros.has(n)?"SFC 宏":"",info.browser?"":"无浏览器导出",t.fixed?"已有固定结果":"",
    outcome==="dynamic"?"含 dynamic":"",/pending|deferred/.test(projected)?"含延迟成员":"",
    t.requests>1?"两阶段":"",readTests.accepted.includes("typed_"+n)?"赋值对照":"",
    running.apis.includes("vue."+n)?"运行验证":"",late.reads.some(r=>r.name===n)?"展开验证":""].filter(Boolean)
  return {name:n,kind:category(t),stage:t.stage,reason:explanation.reason,explanation:explanation.explanation,
    boundary:explanation.boundary,initial:t.reason,masked:t.masked,requests:t.requests,outcome,
    fixed:t.fixed,overloads:info.calls,signature:ref.signature,code:original.invocation.replaceAll("dev.kjs.npm.vue.",""),
    expr:ref.expr,type:ref.type,projected,old:original.errors.join("\n"),
    early:t.blocked?fixedProblems[n].join("\n"):"",match:t.recovered?t.phases.at(-1).key:"",
    tests:connected.filter(test=>test.api===n),variants:variants.filter(v=>v.name===n),
    probes:probes.filter(p=>p.api===n),tags}
}).sort((a,b)=>a.name.localeCompare(b.name,"en"))
const pass=rows.filter(r=>r.stage>0),cached=rows.filter(r=>r.kind==="blocked"),rest=rows.filter(r=>r.kind==="remain")
assert.equal(rows.length,new Set(rows.map(t=>t.name)).size)
assert.equal(rows.length,notes.size)
assert.equal(proof.ok,pass.length+stock.accepted.length)
assert.ok(proof.klib&&!proof.attempts&&!proof.live)
assert.equal(pass.filter(t=>t.match.length===64).length,pass.length)
assert.equal(connected.length,load("connected").failed)
assert.equal(load("bad").ok+load("connected").ok,0)
assert.equal(readTests.ok,load("typesRejected").failed)
assert.equal(load("typesRejected").attempts+readTests.attempts,0)
assert.ok(live.every(l=>l.ok===survey.filter(x=>!x.errors.length).length))
assert.deepEqual(live.at(-1).queried.slice().sort(),rest.map(t=>t.name).sort())
assert.equal(stages.at(-1).ok,proof.ok)
const totals={size:rows.length,accepted:live[0].ok,buckets:frequency(rows,x=>x.kind),pass:pass.length,
  typed:count(pass,x=>x.outcome==="typed"),dynamic:count(pass,x=>x.outcome==="dynamic"),
  late:count(pass,x=>x.tags.includes("含延迟成员")),inputs:frequency(pass,t=>t.tags[0]),
  origin:frequency(rows,t=>t.outcome),requests:rows.reduce((s,x)=>s+x.requests,0),
  original:stock.accepted.length,offline:proof.ok,all:survey.length,fixed:count(rows,t=>t.fixed),fixedPass:count(pass,t=>t.fixed),
  argsPass:count(rows,r=>r.masked==="ok"),literalMatch:count(cached,r=>r.old===r.early),
  remaining:rest.length,controls:frequency(connected,r=>r.decision),controlCount:connected.length,
  reads:readTests.ok,variants:frequency(variants,r=>r.status),live:live.map(t=>[t.step,t.queried.length]),
  runtime:running.apis.length,expanded:late.first,extraProbes:probes.length,cost:load("cost").stats}
const data={vue:cat.vue,ts:cat.ts,kjs:JSON.parse(read(join(root,"package.json"))).version,
  sourceHash:stock.kotlin,groups,rows,totals}
const serialized=JSON.stringify(data)
assert.doesNotMatch(serialized,/\/Users\/|\/private\/|\/home\//)
const write=(f,text)=>writeFileSync(join(import.meta.dirname,f),text)
const raw=read(join(import.meta.dirname,"template.html"))
write("index.html",raw.replace("/*EVIDENCE*/",()=>serialized.replaceAll("<","\\u003c")))
const headers=["Vue 导出","实验分类","原因","原始回退原因","原 TS 请求次数","原首层投影","只做参数检查","已有固定结果","Kotlin 实参","TS 对照","TS 返回类型","声明位置","原始诊断","提前诊断","判定依据","剩余边界","备注","反例数","投影摘要"]
const values=rows.map(t=>[t.name,groups[t.kind].label,t.reason,t.initial,t.requests,
  ({typed:"不含 dynamic",dynamic:"含 dynamic",unsupported:"根投影失败",lost:"实参丢失"})[t.outcome],
  t.masked==="ok"?"通过":"仍需回退",t.fixed?"是":"否",t.code,t.expr,t.type,t.signature,t.old,t.early,t.explanation,t.boundary,t.tags.join("、"),t.tests.length,t.match])
const csv=x=>'"'+String(x??"").replaceAll('"','""').replace(/[\r\n]+/g," ")+'"'
write("audit.csv","\uFEFF"+[headers,...values].map(row=>row.map(csv).join(",")).join("\r\n")+"\r\n")
console.log(totals)
