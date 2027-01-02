import { buildKlibs } from "../tool/klib-graph.mjs"
import { existsSync,mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync } from "node:fs"
import { join,resolve } from "node:path"
import assert from "node:assert/strict"
import test from "node:test"
test("复用编译器时保留跨模块接口、内联、常量和默认参数的失效传播",async t=>{
  const base = resolve(".kjs")
  mkdirSync(base,{recursive:true})
  const root=mkdtempSync(join(base, "batch-test-"))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  const modules = ["base","parallel","consumer"].map(name=>({name,files:[join(root,name+".kt")],dependsOn:name==="consumer"?["base","parallel"]:[]}))
  const build=()=>buildKlibs({root, modules, targets:["consumer"]})
  const put=(source, index=0)=>writeFileSync(modules[index].files[0],source)
  const start="package api\nconst val N=2\ninline fun fast(i:Int):Int = i+1\nfun inc(i:Int=2):Int = i+1"
  put(start)
  put("package other\nfun twice(i:Int):Int = i*2",1)
  put("fun answer():Int = other.twice(api.fast(api.inc())+api.N)",2)
  const cold=await build()
  const first=cold.get("consumer").input
  assert.deepEqual(await build(),cold)
  put(start.replace("=2):Int = i+1","=2):Int = i+2"))
  const body=await build()
  assert.notEqual(body.get("base").hash,cold.get("base").hash)
  assert.equal(body.get("consumer").input,first)
  for(const change of ["N=3","i+3","i:Int=3"]){
    const from=change.startsWith("N")?"N=2":change.includes("Int")?"i:Int=2":"i+1"
    put(start.replace(from,change))
    const current=await build()
    assert.notEqual(current.get("consumer").input,first)
  }
  const target=join(root,"modules/consumer/current/consumer.klib")
  const before=readFileSync(target)
  writeFileSync(target,"broken")
  await build()
  assert.deepEqual(readFileSync(target),before)
  put("invalid Kotlin")
  await assert.rejects(build,/error/i)
  assert.deepEqual(readFileSync(target),before)
})

test("按实际文件系统检查仅大小写不同的模块，冲突时保留原产物", async t=>{
  const base=resolve(".kjs")
  mkdirSync(base,{recursive:true})
  const root=mkdtempSync(join(base,"case-test-"))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  const modules=["Core","core"].map((name,i)=>{
    const file=join(root,"Source"+i+".kt")
    writeFileSync(file,"fun value"+i+"(): Int = "+i)
    return {name,files:[file]}
  })
  const output=name=>join(root,"modules",name,"current",name+".klib")
  mkdirSync(join(root,"modules","Core","current"),{recursive:true})
  writeFileSync(output("Core"),"previous")
  const build=()=>buildKlibs({root,modules,targets:["Core","core"]})
  if (existsSync(output("core"))) {
    await assert.rejects(build,/目录冲突.*Core.*core/)
    assert.equal(readFileSync(output("Core"),"utf8"),"previous")
  } else {
    const states=await build()
    assert.notEqual(states.get("Core").hash,states.get("core").hash)
    assert.deepEqual(await build(),states)
  }
})

test("不允许循环依赖、重复模块和依赖编译插件的环境使用纯模块入口", async () => {
  const root = resolve(".kjs")
  const base = { name: "base", files: ["source.kt"] }
  const build = modules => buildKlibs({root, modules, targets:["base"]})
  await assert.rejects(build([base, base]), /重复/)
  await assert.rejects(build([{...base, dependsOn:["base"]}]), /循环/)
  await assert.rejects(build([{...base, friends:["other"]}]), /无效/)
  await assert.rejects(build([{...base, plugins:["other"]}]), /无效/)
})
