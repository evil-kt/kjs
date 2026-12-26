import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join,resolve} from "node:path"
import test from "node:test"
import {navigationFixture,navigationKotlin} from "../scripts/navigation-fixture.mjs"
import {projectAt} from "../tool/project.mjs"
import {projectApi} from "../tool/api.mjs"

function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-map-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,"node_modules/catalog")
  const setup=navigationFixture(dir)
  mkdirSync(join(root,"src"))
  writeFileSync(join(root,"package.json"),JSON.stringify({dependencies:{catalog:"*"}}))
  writeFileSync(join(root,"kotlin.json"),JSON.stringify({platform:"browser"}))
  writeFileSync(join(root,"src/Navigation.kt"),navigationKotlin)
  function inspect(){
    const api=projectApi(projectAt(root),undefined,{idea:true})
    const targets=Array.from(api.navigation.values()).flat()
    return {targets,caption:targets.find(t=>t.name==="caption"),files:[...api.navigationInputs]}
  }
  return {root,dir,inspect,...setup}
}

test("npm export navigation follows aliased barrels, retains overloads and uses LF-normalized UTF-16 offsets",t=>{
  const {root,dir,code,inspect}=fixture(t)
  const {targets,caption,files}=inspect()
  assert.equal(caption.identifier,"original")
  assert.equal(caption.source.file,join(dir,"src/author.ts"))
  assert.equal(caption.source.offset,code.replaceAll("\r\n","\n").indexOf("original"))
  assert.ok(files.includes(join(dir,"dist/author.d.ts.map")))
  assert.ok(files.includes(caption.source.file))
  assert.equal(targets.find(t=>t.name==="version").source,undefined)
  assert.deepEqual(targets.filter(t=>t.name==="choice").map(t=>t.line),[3,4])
  const why=JSON.parse(execFileSync(process.execPath,[resolve(import.meta.dirname,"../bin/kjs.mjs"),"why","catalog#caption"],
    {cwd:root,encoding:"utf8"}))[0].symbol
  assert.equal(why.declarations[0].path,caption.file)
  assert.deepEqual(why.declarations[0].source,{path:caption.source.file,line:2,column:17})
  assert.equal(projectApi(projectAt(root)).navigation,undefined)
})

test("unusable declaration maps stay on the declaration, never outside the package",t=>{
  const {root,dir,put,map,code,inspect}=fixture(t)
  const outside=join(root,"private.ts")
  writeFileSync(outside,code)
  symlinkSync(outside,join(dir,"src/link.ts"))
  for (const value of ["{", {...map,sources:["missing.ts"]}, {...map,sources:["link.ts"]},
    {...map,sourceRoot:"https://invalid.invalid/"}, {...map,sourceRoot:"../../../",sources:["private.ts"]}]) {
    put("dist/author.d.ts.map",value)
    const {caption,files}=inspect()
    assert.equal(caption.file,join(dir,"dist/author.d.ts"))
    assert.equal(caption.source,undefined)
    assert.ok(!files.includes(outside))
  }
  put("dist/author.d.ts.map",map)
  put("src/author.ts",code.replace("original","renamed"))
  assert.equal(inspect().caption.source,undefined)
  put("src/author.ts",code)
  put("dist/author.d.ts","export declare function original(label: string): string;\n//# sourceMappingURL=data:application/json;base64,"+
    Buffer.from(JSON.stringify(map)).toString("base64"))
  assert.equal(inspect().caption.source.file,join(dir,"src/author.ts"))
})
