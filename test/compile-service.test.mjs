import { test } from "node:test"
import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"
import { compilerClient, serveCompiler, serviceKey, snapshotFile } from "../tool/compile-service.mjs"
import { liveModules, sourceTracker } from "../tool/live-modules.mjs"

function scratch(t) {
  const root=resolve(".kjs")
  mkdirSync(root,{recursive:true})
  const dir=mkdtempSync(join(root,"service-test-"))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
  return dir
}

test("服务串行化多个客户端，断开重连不重启，显式结束释放会话", async t => {
  const dir=scratch(t), id=serviceKey(dir,[import.meta.filename])
  let count=0, closed=false
  serveCompiler(id,async()=>{
    const before=count
    await sleep(10)
    return count=before+1
  },async()=>{closed=true},1500)
  const a=await compilerClient(id),b=await compilerClient(id)
  t.after(()=>{a.close();b.close()})
  assert.deepEqual((await Promise.all([a.sync(),b.sync()])).sort(),[1,2])
  a.close()
  const c=await compilerClient(id)
  assert.equal(await c.sync(),3)
  await c.stop()
  assert.ok(closed)
  c.close()
})

test("临时目录过长时服务端和客户端使用同一个短套接字路径", {skip:process.platform==="win32"}, async t=>{
  const dir=scratch(t), id=serviceKey(dir,[import.meta.filename])
  const long=join(dir,"长路径".repeat(16))
  mkdirSync(long)
  const previous=process.env.TMPDIR
  let service
  try {
    process.env.TMPDIR=long
    service=await import("../tool/compile-service.mjs?long-tmpdir")
  } finally {
    if (previous===undefined) delete process.env.TMPDIR
    else process.env.TMPDIR=previous
  }
  service.serveCompiler(id,async()=>42,async()=>{},1500)
  const client=await service.compilerClient(id)
  t.after(()=>client.close())
  assert.equal(await client.sync(),42)
  await client.stop()
  assert.equal(await service.compilerClient(id),undefined)
})

test("源文件和快照内容必须同时匹配；缺损快照不得交给开发服务器",t=>{
  const dir=scratch(t),scan=sourceTracker([{dir}]),file=join(dir,"input.kt")
  const id=serviceKey(dir,[import.meta.filename])
  const cache=snapshotFile(dir,id)
  writeFileSync(file,"val x=1")
  const {key}=scan()
  cache.save(key,"export const x=1")
  assert.equal(cache.load(key),"export const x=1")
  assert.deepEqual(scan().changed,[])
  writeFileSync(file,"val x=2")
  const next=scan({verify:false})
  assert.equal(cache.load(next.key),undefined)
  assert.deepEqual(next.changed,[file])
  assert.equal(scan().key,next.key)
  rmSync(file)
  assert.deepEqual(scan({verify:false}).changed,[file])
  const path=join(dir,id+".json")
  writeFileSync(path,readFileSync(path,"utf8").replace("x=1","x=9"))
  assert.equal(cache.load(key),undefined)
  writeFileSync(path,"{")
  assert.equal(cache.load(key),undefined)
})

test("开发模块只替换变化文件，损坏的增量不能覆盖上一轮",t=>{
  const dir=scratch(t), entry=join(dir,"main.mjs"),file=join(dir,"child.mjs")
  writeFileSync(entry,'export * from "./child.mjs"')
  writeFileSync(file,"export const x=1")
  const modules=liveModules()
  modules.apply({entry,mode:"cold"})
  const id=modules.resolve("./child.mjs",modules.entry)
  assert.equal(modules.load(id),"export const x=1")
  writeFileSync(file,"export const x=2")
  assert.throws(()=>modules.apply({entry,emitted:["child.mjs","../bad.mjs"]}))
  assert.equal(modules.load(id),"export const x=1")
  assert.deepEqual(modules.apply({entry,emitted:["child.mjs"]}),[id])
  assert.equal(modules.load(id),"export const x=2")
  writeFileSync(file,"export const x=3")
  writeFileSync(entry,'export { x } from "./child.mjs"')
  const delta={entry,mode:"incremental",emitted:"child.mjs",outputs:["child.mjs","main.mjs"]}
  assert.deepEqual(modules.apply(delta),[id,modules.entry])
  assert.equal(modules.load(modules.entry),readFileSync(entry,"utf8"))
  writeFileSync(file,"export const x=4")
  assert.deepEqual(modules.apply({entry,emitted:"child.mjs"}),[id])
  const fresh=liveModules()
  fresh.restore(modules.serialize())
  assert.equal(fresh.load(id),"export const x=4")
  rmSync(file)
  writeFileSync(entry,"export const x=3")
  assert.ok(fresh.apply({entry,emitted:["main.mjs"],deleted:["child.mjs"]}).includes(id))
  assert.equal(fresh.load(id),undefined)
})

test("最后一个客户端离开后按空闲期限关闭", async t => {
  const id = serviceKey(scratch(t),[import.meta.filename])
  const stopped = Promise.withResolvers()
  serveCompiler(id, async () => 1, stopped.resolve, 250)
  const client = await compilerClient(id)
  assert.equal(await client.sync(), 1)
  client.close()
  const timer = setTimeout(() => stopped.reject(Error("空闲关闭超时")), 5000)
  await stopped.promise.finally(() => clearTimeout(timer))
  assert.equal(await compilerClient(id), undefined)
})
