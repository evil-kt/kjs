import {execFileSync} from "node:child_process"
import assert from "node:assert/strict"
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {dirname,join} from "node:path"
import {extract} from "tar"
import ts from "typescript"
import {compileProject} from "../tool/compile.mjs"

export const examples = join(import.meta.dirname,"../examples")
export const text = path=>readFileSync(path,"utf8")
export const write = (path,data)=>{
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,typeof data==="string"?data:JSON.stringify(data))
  return path
}
export function temp(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs async-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
export function fixture(root,name="shelf",deps={},options={}) {
  const put=(path,data)=>write(join(root,path),data)
  const read=path=>text(join(root,path))
  const settings={name,platform:["kotlin","es"],typescript:{fallback:"error"},
    output:{type:"library",dir:"dist",includeKlib:true},...options}
  put("package.json",{name,type:"module",private:true,dependencies:deps})
  put("kotlin.json",settings)
  const compile=()=>compileProject(root,{force:true})
  return {root,put,read,settings,compile}
}

export const stdlib=join(examples,"klib/consumer/vendor/evil-kt-stdlib-0.0.1-2.5.0.tgz")
export async function install(root,name,file) {
  const cwd=join(root,"node_modules",name)
  mkdirSync(cwd,{recursive:true})
  await extract({file,cwd,strip:1})
  return cwd
}
export function run(root,source) {
  return execFileSync(process.execPath,["--input-type=module","--eval",source],{
    cwd:root,encoding:"utf8",timeout:30_000
  })
}

// Run only in the disposable Node consumer. Observe the initial resolver
// and the promise returned by the JS entry, before adding our own observer.
// These fixtures either finish inline or suspend for one queueMicrotask.
export const directCompletion=`
  async function directUnit(invoke, suspended=false, failure=false) {
    const Native=globalThis.Promise
    const created=[], resolved=[], rejected=[], order=[]
    let reactions=0, task
    class Probe extends Native {
      constructor(executor) {
        super((yes,no)=>executor(
          (...args)=>{resolved.push(args);yes(...args)},
          reason=>{rejected.push(reason);no(reason)}))
        created.push(this)
      }
      then(...args) {reactions++;return super.then(...args)}
      static get [Symbol.species]() {return Native}
    }
    try {
      globalThis.Promise=Probe
      task=invoke()
    } finally {globalThis.Promise=Native}
    const observed=Native.prototype.then.call(task,value=>{
      order.push("done")
      assert.equal(failure,false)
      assert.equal(value,undefined)
    },error=>{
      order.push("done")
      assert.equal(failure,true)
      assert.equal(error,rejected[0])
    })
    queueMicrotask(()=>{order.push("first");queueMicrotask(()=>order.push("second"))})
    await observed
    await Native.resolve()
    assert.equal(reactions,0,"unexpected internal Promise.then")
    assert.equal(created.length,1)
    assert.equal(task,created[0])
    assert.deepEqual(resolved,failure?[]:[[undefined]])
    assert.equal(rejected.length,failure?1:0)
    assert.deepEqual(order,suspended?["first","done","second"]:["done","first","second"])
  }
`
export function tsCheck(file) {
  const program=ts.createProgram([file],{strict:true,noEmit:true,types:[],target:ts.ScriptTarget.ES2022,
    module:ts.ModuleKind.NodeNext,moduleResolution:ts.ModuleResolutionKind.NodeNext})
  const issues=ts.getPreEmitDiagnostics(program)
  assert.deepEqual(issues.map(d=>d.code),[],ts.formatDiagnostics(issues,{
    getCurrentDirectory:()=>dirname(file),getCanonicalFileName:p=>p,getNewLine:()=>"\n"}))
}
