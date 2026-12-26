import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { execFileSync,spawnSync } from "node:child_process"
import { lstatSync, realpathSync, unlinkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join,resolve } from "node:path"
import { tmpdir } from "node:os"
import { extract } from "tar"
import { fixtureRegistry } from "../scripts/runtime-registry.mjs"
import { runtimeDir } from "../lib/runtime-packages.js"
import { consumer } from "./preview/consumer.mjs"
import { cacheRoot } from "../lib/toolchain.js"

const repo=resolve(import.meta.dirname,"..")
const version=JSON.parse(readFileSync(join(repo,"package.json"))).version
const managers=(process.env.KJS_TEST_PACKAGE_MANAGERS || "npm").split(",")
for (const id of managers) test(id+" fetches both pinned runtimes through an authenticated project mirror",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"kjs mirror-"))
  const app=join(dir,"app"),home=join(dir,"home"),cache=join(dir,"cache")
  const detached=process.env.KJS_TEST_CLI_ARCHIVE ? consumer(t) : null
  detached?.install()
  const installed=detached?.path("node_modules/@evil-kt/kjs") ?? join(app,"node_modules/@evil-kt/kjs")
  const registry=await fixtureRegistry(dir,true)
  t.after(async()=>{
    await registry.close()
    rmSync(dir,{recursive:true,force:true})
  })
  for (const path of [app,installed,home,cache]) mkdirSync(path,{recursive:true})
  if (!detached) await extract({file:join(repo,"release/npm/evil-kt-kjs-"+version+".tgz"),cwd:installed,strip:1,strict:true})
  const lock=JSON.parse(readFileSync(join(installed,"lib/runtime.lock.json")))
  if (!detached) symlinkSync(join(repo,"node_modules"),join(installed,"node_modules"),"dir")
  // Reuse only compiler inputs from prepack. Each manager has an empty
  // runtime cache, a fresh home directory and a different registry URL.
  for (const sub of ["files","jre","builtins"]) symlinkSync(join(cacheRoot,sub),join(cache,sub),"dir")
  const env={...process.env}
  for(const key of Object.keys(env)) if (/^(npm_|yarn_|pnpm_|bun_|deno_|KJS_PACKAGE_MANAGER)/i.test(key)) delete env[key]
  Object.assign(env,{HOME:home,KJS_CACHE:cache,KJS_OFFLINE:"0",npm_config_cache:join(home,"npm"),DENO_DIR:join(home,"deno"),
    BUN_INSTALL_CACHE_DIR:join(home,"bun"),YARN_CACHE_FOLDER:join(home,"yarn"),XDG_CACHE_HOME:join(home,"cache"),
    XDG_DATA_HOME:join(home,"data"),COREPACK_ENABLE_PROJECT_SPEC:"0"})
  const url=registry.url
  const release=execFileSync(id,["--version"],{cwd:app,env,encoding:"utf8"}).match(/\d+\.\d+\.\d+/)[0]
  t.diagnostic(id+" "+release)
  const marker={npm:"package-lock.json",pnpm:"pnpm-lock.yaml",yarn:"yarn.lock",bun:"bun.lock",deno:"deno.lock"}[id]
  const files={
    [marker]:id==="yarn" ? "# existing lock\n" : id==="pnpm" ? "lockfileVersion: '9.0'\n" : "{}\n",
    "package.json":JSON.stringify({name:"consumer",private:true,packageManager:id+"@"+release}),
    "kotlin.json":JSON.stringify({platform:"kotlin",compilerPlugins:[]}),
    ".npmrc":"registry=http://127.0.0.1:1/\n@evil-kt:registry="+url+"\n"+url.slice(5)+":_authToken=kjs-fixture-token\nfetch-retries=0\n"
  }
  if (id==="yarn" && !release.startsWith("1.")) files[".yarnrc.yml"]=`unsafeHttpWhitelist: ["127.0.0.1"]
npmRegistryServer: "http://127.0.0.1:1"
npmScopes:
  evil-kt:
    npmRegistryServer: "${url}"
    npmAlwaysAuth: true
    npmAuthToken: "kjs-fixture-token"
`
  if (id==="bun") files["bunfig.toml"]='[install.scopes]\n"@evil-kt" = {url = "'+url+'", token = "kjs-fixture-token"}\n'
  for(const [name,value] of Object.entries(files)) writeFileSync(join(app,name),value)
  const cli=(...args)=>spawnSync(process.execPath,[join(installed,"bin/kjs.mjs"),"setup",...args],{cwd:app,env,encoding:"utf8",timeout:90000})
  assert.match(cli("--offline").stderr,/Missing or invalid cached npm package/)
  assert.deepEqual(registry.requests(),[])
  if (id==="npm") {
    const token="fixture-invalid-credential"
    writeFileSync(join(app,".npmrc"),files[".npmrc"].replace("kjs-fixture-token",token))
    const denied=cli()
    assert.notEqual(denied.status,0)
    assert.match(denied.stderr,/registry authentication failed.*@evil-kt.*kjs setup/)
    assert.doesNotMatch(denied.stdout+denied.stderr,/fixture-invalid-credential|_authToken|http:\/\//)
    writeFileSync(join(app,".npmrc"),files[".npmrc"])
  }
  const result=cli()
  assert.equal(result.status,0,result.stderr+" "+registry.requests().join(","))
  const downloads=()=>registry.requests().filter(path=>path.endsWith(".tgz"))
  assert.ok(downloads().some(path=>path.includes("stdlib")))
  assert.ok(!registry.requests().some(path=>path.includes("coroutines")))
  files["kotlin.json"]=JSON.stringify({platform:"kotlin",compilerPlugins:[],coroutines:true})
  writeFileSync(join(app,"kotlin.json"),files["kotlin.json"])
  env.KJS_PACKAGE_MANAGER=id
  const both=cli()
  assert.equal(both.status,0,both.stderr)
  assert.ok(downloads().some(path=>path.includes("coroutines")))
  for (const spec of Object.values(lock)) {
    const dest=runtimeDir(cache,spec)
    assert.equal(JSON.parse(readFileSync(join(dest,"package.json"))).version,spec.version)
    for(const [path,digest] of Object.entries(spec.files))
      assert.equal(createHash("sha256").update(readFileSync(join(dest,path))).digest("hex"),digest,path)
    assert.ok(registry.requests().some(path=>path.endsWith(spec.version+".tgz")),registry.requests().join(","))
  }
  const requests=registry.requests()
  const link=join(app,"node_modules/@evil-kt/stdlib")
  const expected=realpathSync(runtimeDir(cache,lock.stdlib))
  assert.ok(lstatSync(link).isSymbolicLink())
  assert.equal(realpathSync(link),expected)
  unlinkSync(link)
  assert.equal(cli("--offline").status,0)
  assert.equal(realpathSync(link),expected)
  writeFileSync(join(runtimeDir(cache,lock.stdlib),"dist/stdlib.mjs"),"corrupt")
  assert.match(cli("--offline").stderr,/Missing or invalid cached npm package @evil-kt\/stdlib/)
  assert.deepEqual(registry.requests(),requests)
  assert.deepEqual(readdirSync(app).sort(),[...Object.keys(files),"node_modules"].sort())
  assert.deepEqual(readdirSync(join(app,"node_modules/@evil-kt")).sort(),detached?["stdlib"]:["kjs","stdlib"])
  for(const [name,value] of Object.entries(files)) assert.equal(readFileSync(join(app,name),"utf8"),value)
})
