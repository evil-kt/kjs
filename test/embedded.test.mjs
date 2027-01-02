import test from "node:test"
import assert from "node:assert/strict"
import {EventEmitter} from "node:events"
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {embeddedProjection, embeddedSources, embeddedChannel} from "../tool/embedded.mjs"

function provider(project) {
  return {name:"sample",embeddedKotlin:{version:1,extensions:[".note"],project}}
}

test("UTF-16 ranges, owner routing, unsaved changes and cleanup",t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-embedded-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,"Example.note")
  const original="📚\r\n[record.title]"
  writeFileSync(file,original)
  mkdirSync(join(root,"node_modules"))
  writeFileSync(join(root,"node_modules/Ignored.note"),original)
  writeFileSync(join(root,"Ignored.txt"),original)
  writeFileSync(join(root,"Excluded.note"),original)
  const plugin=provider(({text})=>{
    if (!text.includes("[")) return
    return {regions:[{start:text.indexOf("[")+1,end:text.indexOf("]"),prefix:"fun f() = "}]}
  })
  const model=embeddedSources({roots:[root],root,exclude:["Excluded.note"]},[plugin])
  const [snapshot]=model.documents
  assert.equal(model.documents.length,1)
  assert.equal(snapshot.source,original.replace("\r\n","\n"))
  assert.equal(snapshot.regions[0].start,4)
  assert.equal(snapshot.source.slice(4,snapshot.regions[0].end),"record.title")
  const bus=new EventEmitter(), replies=[]
  const channel=embeddedChannel(bus,r=>replies.push(r),new Map([["app",model]]))
  const send=(text,changes={})=>bus.emit("line",JSON.stringify({event:"embedded",file,text,module:"app",revision:3,...changes}))
  send("[unsaved]",{module:"unrelated"})
  send("[unsaved]",{file:join(root,"Ignored.txt")})
  assert.equal(replies.length,0)
  send("[unsaved]")
  assert.equal(replies[0].regions[0].end,8)
  assert.equal(replies[0].revision,3)
  send("[]")
  assert.match(replies[1].error,/invalid/i)
  send("plain")
  assert.deepEqual(replies[2].regions,[])
  channel.close()
  send("[ignored]")
  assert.equal(replies.length,3)
})

test("invalid source ranges and duplicate claims fail before injection",()=>{
  const project={roots:[]}
  for (const regions of [[],[{start:-1,end:1}],[{start:1,end:4}],[{start:0,end:2},{start:1,end:3}]])
    assert.throws(()=>embeddedProjection({project:()=>({regions})},"example.note","123"),/Invalid/)
  const plugin=provider(()=>undefined)
  assert.throws(()=>embeddedSources(project,[plugin,plugin]),/duplicate/)
  for (const ext of [".kt","*",".foo/bar"]) {
    plugin.embeddedKotlin.extensions=[ext]
    assert.throws(()=>embeddedSources(project,[plugin]),/extension/)
  }
  assert.equal(embeddedSources(project,[{name:"plain"}]),undefined)
})
