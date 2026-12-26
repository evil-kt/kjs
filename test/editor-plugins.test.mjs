import test from "node:test"
import assert from "node:assert/strict"
import {EventEmitter} from "node:events"
import {setImmediate as tick} from "node:timers/promises"
import {editorPlugins,editorChannel} from "../tool/editor-plugins.mjs"
import {referenceChannel} from "../tool/idea-queries.mjs"
import kvue from "../examples/kvue-editor/editor.mjs"

const provider=project=>({name:"demo",editor:{version:1,annotations:["demo.Component"],project}})
const create=(...plugins)=>editorPlugins({imports:{plugins}},{})

test("separate editor and reference requests, coalesce edits and ignore late successes and failures",async()=>{
  const bus=new EventEmitter(),received=[],pending=[]
  const send=e=>received.push(e)
  const service=create(provider(({calls},{signal})=>new Promise((resolve,reject)=>pending.push({calls,signal,resolve,reject}))))
  const editor=editorChannel(bus,send,new Map([["app",service]]))
  const refs=referenceChannel(bus,send,[])
  const update=revision=>bus.emit("line",JSON.stringify({event:"editor",module:"app",revision,snapshot:{classes:[],calls:[revision]}}))
  update(1);update(2);update(3)
  assert.ok(pending[0].signal.aborted)
  pending[0].resolve({})
  await tick()
  assert.deepEqual(pending.map(p=>p.calls),[[1],[3]])
  update(4)
  pending[1].reject(Error("stale"))
  await tick()
  pending[2].resolve({})
  await tick()
  assert.deepEqual(received.map(e=>[e.event,e.revision]),[["editor",4]])
  update(3)
  assert.equal(pending.length,3)
  update(5)
  pending[3].reject(Error("active"))
  await tick()
  assert.equal(received.at(-1).error,"active")
  bus.emit("line",JSON.stringify({revision:1,overlays:{},renames:[]}))
  await tick();await tick()
  assert.equal(received.at(-1).event,"references")
  editor.close()
  await refs.close()
  assert.equal(bus.listenerCount("line"),0)
})

test("editor output is scoped to source owners and colliding declarations fail",async()=>{
  const run=(...plugins)=>create(...plugins).project({classes:[{anchor:2,package:"sample"}],calls:[]},new AbortController().signal)
  const file={owner:2,package:"sample",file:"Card.kt",callables:["card"],classifiers:[],source:"package sample\nfun card() {}"}
  const plugin=provider(()=>({files:[file]}))
  assert.equal(create(),undefined)
  assert.deepEqual((await run(plugin)).files,[file])
  await assert.rejects(run(plugin,plugin),/Conflicting virtual declaration/)
  for(const change of [{file:"../escape.kt"},{owner:1},{package:"other"},{origins:{title:3}}])
    await assert.rejects(run(provider(()=>({files:[{...file,...change}]}))),/Invalid editor declaration/)
  await assert.rejects(run(provider(()=>({diagnostics:[{code:"X",message:"Y",anchor:3}]}))),/Invalid editor diagnostic/)
  await assert.rejects(run(provider(()=>({links:[{from:2,to:3}]}))),/Invalid navigation anchor/)
  assert.throws(()=>create({name:"unsupported",editor:{version:2}}),/Invalid editor provider/)
  assert.deepEqual(create(kvue).config.plugins,["kvue-editor"])
})

test("scoped declarations and methods expose only their own navigation anchors",async()=>{
  const owner={anchor:1,package:"demo",properties:[],methods:[{anchor:2}],
    nested:[{anchor:3,properties:[{anchor:4}]}]}
  function run(target) {
    const plugin=provider(()=>({files:[{owner:1,package:"demo",file:"Grid.kt",source:"package demo",
      classifiers:["Grid"],callables:["show"],origins:{"Scope.row":target,first:2}}]}))
    return create(plugin).project({classes:[owner],calls:[]}, new AbortController().signal)
  }
  assert.equal((await run(4)).files[0].origins["Scope.row"],4)
  await assert.rejects(run(5),/Invalid editor declaration/)
})
