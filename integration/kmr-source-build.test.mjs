import assert from "node:assert/strict"
import test from "node:test"
import {pathToFileURL} from "node:url"
import {spawnSync} from "node:child_process"
import {appendFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from "node:fs"
import {join,resolve} from "node:path"
import {bundled,readKmrSources} from "../scripts/kmr-sources.mjs"
import {kmrFiles,kmrJar} from "../tool/kmr.mjs"
import {cacheRoot} from "../lib/toolchain.js"

test("KMR builds from pinned sources, caches by bytes and accepts an explicit development tree",t=>{
  const root=resolve(import.meta.dirname,"..")
  const base=join(root,".kjs")
  mkdirSync(base,{recursive:true})
  const dir=mkdtempSync(join(base,"kmr build, "))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  // Only the toolchain resolver is shared. Start without a model JAR,
  // Gradle project, Maven repository or compiled KMR classes.
  const home=join(dir,"home")
  const app=join(dir,"consumer")
  const model=join(app,kmrJar)
  const pin=join(app,"vendor/kmr")
  const local=join(dir,"upstream")
  mkdirSync(home)
  mkdirSync(join(app,"lib"),{recursive:true})
  const resolver=join(root,"lib/toolchain.js")
  const entry=join(app,"lib/toolchain.js")
  // Windows 普通用户可能无权创建文件符号链接。只转发工具链解析器，不复制已构建的模型。
  if (process.platform==="win32") writeFileSync(entry,"export * from "+JSON.stringify(pathToFileURL(resolver).href))
  else symlinkSync(resolver,entry)
  for(const file of ["scripts/kmr-sources.mjs","scripts/prepare-kmr.mjs","tool/kmr.mjs","toolchain.lock.json"])
    cpSync(join(root,file),join(app,file))
  cpSync(bundled,pin,{recursive:true})
  const source=readKmrSources(pin)
  const run=(extra={},success=true)=>{
    const env={...process.env,HOME:home,GRADLE_USER_HOME:join(home,".gradle"),KMR_HOME:"",
      KJS_CACHE:cacheRoot,
      JDK_JAVA_OPTIONS:'-Duser.home="'+home+'"',...extra}
    const result=spawnSync(process.execPath,["scripts/prepare-kmr.mjs"],{env,cwd:app,encoding:"utf8",timeout:120000})
    assert.ifError(result.error)
    assert.equal(result.status===0,success,result.stdout+result.stderr)
    return result
  }
  assert.ok(!existsSync(model))
  run()
  const bytes=readFileSync(model)
  const stamp=statSync(model,{bigint:true}).mtimeNs
  kmrFiles(bytes,source.sha256)
  const offline={KJS_OFFLINE:"1",KJS_CACHE:join(dir,"empty")}
  run(offline)
  assert.equal(statSync(model,{bigint:true}).mtimeNs,stamp)
  writeFileSync(model,"invalid")
  assert.match(run(offline,false).stderr,/Missing or invalid cached file/)
  writeFileSync(model,bytes)
  cpSync(pin,local,{recursive:true})
  const path=source.common.find(name=>name.endsWith("/OriginFlow.kt"))
  appendFileSync(join(local,path),"\nclass LocalBuildProof\n")
  run({KMR_HOME:local})
  const updated=readFileSync(model)
  const actual=kmrFiles(updated,readKmrSources(local,false).sha256)
  assert.ok(actual["dev/evilkt/kmr/compiler/LocalBuildProof.class"])
  assert.throws(()=>kmrFiles(updated,source.sha256),/digest mismatch/)
  appendFileSync(join(pin,path),"\n// changed after pinning\n")
  assert.match(run(offline,false).stderr,/snapshot does not match/)
  assert.deepEqual(readFileSync(model),updated)
  assert.ok(!existsSync(join(home,".m2/repository")))
  assert.ok(!existsSync(join(home,".gradle")))
})
