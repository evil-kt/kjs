// The CLI records both exact external runtimes. Test and publish the same bytes.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { extract } from "tar"
import { cacheRoot, runtimeVersions } from "../lib/toolchain.js"
import { fixtureRegistry } from "./runtime-registry.mjs"
import { packRuntimes } from "./runtime-release.mjs"
import { languageJar, verifyLanguage } from "./language-runtime.mjs"
import { kmrFiles, kmrJar } from "../tool/kmr.mjs"
import { selectedKmrSources } from "./kmr-sources.mjs"
import { checkReleaseCompatibility } from "../tool/idea-compatibility.mjs"

const root = resolve(import.meta.dirname, "..")
const read = file => readFileSync(file, "utf8")
const json = file => JSON.parse(read(file))
const write = (file,value) => writeFileSync(file,JSON.stringify(value,null,2)+"\n")
const sha = file => createHash("sha256").update(readFileSync(file)).digest("hex")
const pkg = json(join(root,"package.json"))
const lock = json(join(root,"package-lock.json"))
const release = join(root,"release","npm")
const filename = "evil-kt-kjs-"+pkg.version+".tgz"
const artifact = join(release,filename)
const registry = "https://registry.npmjs.org/"
const temporary = () => realpathSync(mkdtempSync(join(tmpdir(),"kjs-npm-release-")))
const npm = (cwd,...args) => execFileSync("npm",args,{cwd,encoding:"utf8",maxBuffer:8*1024*1024,
  env:{...process.env,NODE_PATH:"",npm_config_audit:"false",npm_config_fund:"false"}})

function checkVersion() {
  assert.equal(pkg.name,"@evil-kt/kjs")
  assert.ok(!pkg.private)
  assert.equal(pkg.bin.kjs,"./bin/kjs.mjs")
  checkReleaseCompatibility(pkg)
  assert.equal(pkg.scripts.postinstall,"node bin/install.mjs")
  assert.match(pkg.version,/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
  for (const item of [lock,lock.packages[""]]) {
    assert.equal(item.name,pkg.name)
    assert.equal(item.version,pkg.version)
  }
  const xml=read(join(root,"idea/resources/META-INF/plugin.xml"))
  assert.equal(xml.match(/<version>([^<]*)<\/version>/)?.[1],pkg.version,"IDEA version mismatch")
  assert.deepEqual(pkg.publishConfig,{access:"public",registry})
  assert.equal(pkg.repository.url,"git+https://github.com/evil-kt/kjs.git")
  for (const spec of Object.values({...pkg.dependencies,...pkg.optionalDependencies}))
    assert.doesNotMatch(spec,/^(file|link|workspace):/)
}

function packageManifest() {
  const { scripts, devDependencies, workspaces, ...runtime } = pkg
  return {...runtime, scripts:{postinstall:scripts.postinstall}}
}

async function pack() {
  const dir=temporary()
  const stage=join(dir,"package")
  try {
    mkdirSync(stage)
    const pins=await packRuntimes({dest:dir})
    // Use npm's own packlist, including its handling of ignored compiled
    // files. Stage separately so a failed pack never edits package.json.
    const [plan]=JSON.parse(npm(root,"pack","--ignore-scripts","--dry-run","--json"))
    for (const {path} of plan.files) {
      if (path==="package.json" || path==="README.md") continue
      assert.ok(path==="LICENSE" || pkg.files.some(p=>path===p || path.startsWith(p+"/")),path)
      assert.ok(!path.split("/").some(p=>p.startsWith(".") || p==="node_modules"),path)
      if (path !== languageJar && path !== kmrJar) assert.doesNotMatch(path,/\.(log|pem|key|tgz|zip|jar|iml|map|klib)$/i)
      assert.ok(!path.startsWith("compiler/overlay/"),path)
      assert.ok(!path.startsWith("compiler/stdlib/dist/") && !path.startsWith("packages/coroutines/src/"),path)
      const src=join(root,path),dest=join(stage,path)
      assert.ok(lstatSync(src).isFile(),path)
      mkdirSync(dirname(dest),{recursive:true})
      copyFileSync(src,dest)
    }
    write(join(stage,"package.json"),packageManifest())
    write(join(stage,"lib/runtime.lock.json"),pins)
    copyFileSync(join(root,"docs/npm.md"),join(stage,"README.md"))
    const [result]=JSON.parse(npm(stage,"pack","--ignore-scripts","--json","--pack-destination",dir))
    assert.equal(result.filename,filename)
    assert.deepEqual(result.files.map(f=>f.path).sort(),plan.files.map(f=>f.path).sort())
    mkdirSync(release,{recursive:true})
    for (const [kind,{version}] of Object.entries(pins)) {
      const name="evil-kt-"+kind+"-"+version+".tgz"
      for (const file of [name,name+".sha256"]) renameSync(join(dir,file),join(release,file))
    }
    renameSync(join(dir,filename),artifact)
    writeFileSync(artifact+".sha256",sha(artifact)+"  "+filename+"\n")
    console.log("[release]",filename,result.entryCount,"files,",result.size,"bytes")
    console.log(result.integrity)
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

async function verify() {
  const dir=temporary()
  try {
    assert.equal(read(artifact+".sha256"),sha(artifact)+"  "+filename+"\n")
    const expected=packageManifest()
    const contents=join(dir,"archive")
    mkdirSync(contents)
    await extract({file:artifact,cwd:contents,strip:1,strict:true})
    const manifest=json(join(contents,"package.json"))
    assert.deepEqual(manifest,expected)
    verifyLanguage(readFileSync(join(contents,languageJar)),manifest)
    kmrFiles(readFileSync(join(contents,kmrJar)),selectedKmrSources().sha256)
    assert.ok(!existsSync(join(contents,"vendor/kmr")),"KMR build inputs leaked into npm package")
    const paths=[manifest.bin.kjs,manifest.types,"LICENSE","THIRD_PARTY_NOTICES.md","packages/stdlib/NOTICE",
      "packages/coroutines/NOTICE","packages/coroutines/artifacts.lock.json","lib/runtime.lock.json",
      "bin/install.mjs","compiler/fir/PublicInterop.kt","compiler/fir/ObjectLiterals.kt",
      "compiler/backend/CoroutineInterop.kt","compiler/backend/Backend.kt","compiler/backend/JsPipeline.kt","compiler/backend/JsDriver.kt",
      "compiler/backend/JsDriver24.kt","compiler/backend/JsEntry.kt","compiler/backend/InlineValues.kt","compiler/backend/RuntimeCalls.kt",
      "compiler/cli/Standalone.kt","compiler/cli/LightTree24.kt","compiler/cli/LightTree25.kt",
      "tool/Interop.kt","tool/annotations/Annotations.kt","tool/idea.mjs","tool/idea-compatibility.mjs","idea/src/ProjectSync.kt","idea/resources/META-INF/plugin.xml",
      "toolchain.lock.json","lib/toolchain.js",...Object.values(manifest.exports).flatMap(entry=>
        typeof entry==="string" ? entry : Object.values(entry))]
    for (const path of paths) assert.ok(existsSync(join(contents,path)),"Missing "+path)
    assert.ok(!existsSync(join(contents,"compiler/overlay")))
    assert.ok(!existsSync(join(contents,"compiler/stdlib/dist")))
    const runtimes=json(join(contents,"lib/runtime.lock.json"))
    assert.deepEqual(Object.keys(runtimes),Object.keys(runtimeVersions))
    for (const [kind,version] of Object.entries(runtimeVersions)) {
      const spec=runtimes[kind]
      const file="evil-kt-"+kind+"-"+version+".tgz"
      const archive=join(release,file)
      assert.equal(spec.name,"@evil-kt/"+kind)
      assert.equal(spec.version,version)
      assert.equal(spec.sha512,createHash("sha512").update(readFileSync(archive)).digest("hex"))
      assert.equal(read(archive+".sha256"),sha(archive)+"  "+file+"\n")
      const dest=join(dir,kind)
      mkdirSync(dest)
      await extract({file:archive,cwd:dest,strip:1,strict:true})
      const metadata=json(join(dest,"package.json"))
      assert.equal(metadata.name,spec.name)
      assert.equal(metadata.version,version)
      assert.ok(!metadata.private && !metadata.scripts && !metadata.dependencies)
      assert.deepEqual(metadata.publishConfig,{access:"public",registry})
      for (const [path,hash] of Object.entries(spec.files)) assert.equal(sha(join(dest,path)),hash)
      npm(dir,"publish",archive,"--dry-run","--offline","--tag=latest","--ignore-scripts","--loglevel=warn",
        "--access=public","--registry="+registry)
    }
    assert.ok(lstatSync(join(contents,manifest.bin.kjs)).mode & 0o111,"CLI must be executable")

    // Exercise a real install, with no resolution through the checkout.
    const app=join(dir,"consumer")
    mkdirSync(app)
    copyFileSync(artifact,join(app,filename))
    write(join(app,"package.json"),{name:"release-consumer",private:true,type:"module",
      allowScripts:{["file:./"+filename]:true,fsevents:false},
      devDependencies:{[pkg.name]:"file:./"+filename,typescript:pkg.dependencies.typescript,vite:pkg.dependencies.vite}})
    npm(app,"install","--ignore-scripts=false","--foreground-scripts")
    const installed=join(app,"node_modules",pkg.name)
    assert.ok(!lstatSync(installed).isSymbolicLink())
    assert.equal(json(join(installed,"package.json")).version,pkg.version)
    const {$schema:schema,platform}=json(join(app,"kotlin.json"))
    assert.deepEqual(platform,["kotlin","es"])
    assert.equal(schema,"./node_modules/@evil-kt/kjs/schemas/kotlin.schema.json")
    const run=(file,...args)=>execFileSync(file,args,{cwd:app,encoding:"utf8",stdio:["ignore","pipe","inherit"],
      env:{...process.env,NODE_PATH:""}})
    const bin=join(app,"node_modules/.bin/kjs")
    assert.equal(run(bin,"--version").trim(),pkg.version)
    const sample=join(root,"examples/interop")
    cpSync(join(sample,"src"),join(app,"src"),{recursive:true})
    copyFileSync(join(sample,"run.mjs"),join(app,"run.mjs"))
    write(join(app,"kotlin.json"),{...json(join(sample,"kotlin.json")),$schema:schema})
    console.log(run(bin,"compile").trim())
    console.log(run(process.execPath,"run.mjs").trim())
    // The default graph exposes the same package to direct JS/TS consumers.
    assert.ok(lstatSync(join(app,"node_modules/@evil-kt/stdlib")).isSymbolicLink())
    run(process.execPath,"--input-type=module","-e",'import {Pair} from "@evil-kt/stdlib"; new Pair("Ada",4)')
    writeFileSync(join(app,"api.mts"),`import { compile, type KotlinConfig } from "@evil-kt/kjs"
import { kotlinJs } from "@evil-kt/kjs/vite"
const config: KotlinConfig = { platform: "browser", coroutines:true }
const plugin = kotlinJs({ force: false })
export {compile,config,plugin}
`)
    run(join(app,"node_modules/.bin/tsc"),"--strict","--noEmit","--module","nodenext",
      "--target","es2022","--types","node","api.mts")
    writeFileSync(join(app,"entry.js"),'export { current } from "virtual:kotlin"\n')
    writeFileSync(join(app,"verify.mjs"),`import assert from "node:assert/strict"
import { build } from "vite"
import { compile } from "@evil-kt/kjs"
import { kotlinJs } from "@evil-kt/kjs/vite"
assert.equal(typeof compile, "function")
await build({configFile:false,plugins:[kotlinJs()],logLevel:"error",build:{outDir:"bundle",
  lib:{entry:"entry.js",formats:["es"],fileName:()=>"entry.mjs"}}})
const {current}=await import("./bundle/entry.mjs")
assert.equal(current("Kotlin").title,"《Kotlin》")
`)
    run(process.execPath,"verify.mjs")
    const mirror=await fixtureRegistry(join(dir,"mirror"))
    try {
      const isolated=join(dir,"cache")
      mkdirSync(isolated)
      for (const sub of ["files","jre","plugins"]) if (existsSync(join(cacheRoot,sub)))
        symlinkSync(join(cacheRoot,sub),join(isolated,sub),"dir")
      writeFileSync(join(app,".npmrc"),"@evil-kt:registry="+mirror.url+"\nfetch-retries=0\n")
      const cli=(...args)=>execFileSync(bin,args,{cwd:app,encoding:"utf8",stdio:["ignore","pipe","inherit"],
        env:{...process.env,NODE_PATH:"",KJS_CACHE:isolated,KJS_OFFLINE:"0",
          npm_config_offline:"false",npm_config_cache:join(dir,"npm-cache")}})
      verifyRuntimes(app,run,cli,mirror)
    } finally {await mirror.close()}
    // Keep the registry write exclusively in the opt-in Actions job.
    npm(dir,"publish",artifact,"--dry-run","--offline","--ignore-scripts","--loglevel=warn","--access=public",
      "--registry="+registry)
    assert.equal(sha(artifact),sha(join(app,basename(artifact))))
    console.log("[release] Verified install, KLIB, CLI, TypeScript, Vite and npm publish --dry-run")
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

function verifyRuntimes(app,run,cli,mirror) {
  const hashes = () => ["package.json","package-lock.json"].map(file=>sha(join(app,file)))
  const before=hashes()
  const modules=["records","lookup"]
  write(join(app,"kotlin.json"),modules.map(name=>{
    cpSync(join(root,"examples/klib",name,"src"),join(app,name),{recursive:true})
    return {name,include:[name+"/*.kt"],platform:"browser",dependencies:[],
      ...(name==="lookup" ? {coroutines:true} : {compilerOptions:{freeCompilerArgs:["-Xir-per-module"]}}),
      output:{type:"library",dir:"dist/"+name}}
  }))
  writeFileSync(join(app,"lookup/Task.kt"),`import dev.kjs.coroutines.JsTaskScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.*

suspend fun answer(): Int {
    val scope = JsTaskScope()
    return try {
        scope.promise { delay(1); flowOf(42).first() }.await()
    } finally { scope.dispose() }
}
`)
  const [records,lookup]=JSON.parse(cli("env"))
  assert.equal(records.perFile,false)
  assert.equal(lookup.perFile,true)
  assert.deepEqual(records.runtimeLibraries,{stdlib:{package:"@evil-kt/stdlib",version:runtimeVersions.stdlib}})
  assert.deepEqual(lookup.runtimeLibraries,{...records.runtimeLibraries,coroutines:runtimeVersions.coroutines})
  assert.deepEqual(mirror.requests(),[])
  cli("setup","--env","records")
  const downloads=()=>mirror.requests().filter(p=>p.endsWith(".tgz"))
  assert.deepEqual(downloads(),["/mirror/@evil-kt/stdlib/-/evil-kt-stdlib-"+runtimeVersions.stdlib+".tgz"])
  cli("setup")
  assert.equal(downloads().at(1),"/mirror/@evil-kt/coroutines/-/evil-kt-coroutines-"+runtimeVersions.coroutines+".tgz")
  console.log(cli("compile","--offline").trim())
  assert.equal(downloads().length,2)
  const link=join(app,"node_modules/@evil-kt/stdlib")
  assert.ok(lstatSync(link).isSymbolicLink())
  assert.ok(!existsSync(join(app,"node_modules/@evil-kt/coroutines")))
  assert.match(read(join(app,"dist/records/records.mjs")),/from ["']@evil-kt\/stdlib["']/)
  assert.match(read(join(app,"dist/records/records.d.mts")),/from ["']@evil-kt\/stdlib["']/)
  unlinkSync(link)
  assert.match(cli("compile","--offline"),/cache hit/)
  assert.ok(lstatSync(link).isSymbolicLink())
  assert.deepEqual(hashes(),before,"managed runtime resolution modified npm inputs")
  writeFileSync(join(app,"shared.mts"),`import { Pair } from "@evil-kt/stdlib"
import { Pair as LegacyPair } from "@evil-kt/kjs/stdlib"
if (LegacyPair !== Pair) throw Error("Duplicate standard library")
import { entry } from "./dist/records/records.mjs"
import { answer, entryRank, isEntry } from "./dist/lookup/lookup.mjs"
const record: Pair<string, number> = entry("Ada", 4)
record.first.toUpperCase()
record.second.toFixed()
// @ts-expect-error second is numeric
if (false) record.second.toUpperCase()
if (!isEntry(new Pair("Ada", 4))) throw Error("Kotlin did not recognize the JS constructor")
if (!(record instanceof Pair && isEntry(record) && entryRank(record) === 4 && await answer() === 42)) throw Error("Runtime mismatch")
`)
  run(join(app,"node_modules/.bin/tsc"),"--strict","--module","nodenext","--target","es2022","--types","node","shared.mts")
  run(process.execPath,"shared.mjs")
  writeFileSync(join(app,"shared-vite.mjs"),`import assert from "node:assert/strict"
import { build } from "vite"
const result=await build({configFile:false,logLevel:"error",build:{outDir:"shared-bundle",
  lib:{entry:"shared.mjs",formats:["es"],fileName:()=>"entry.mjs"}}})
const ids=[result].flat().flatMap(b=>b.output.flatMap(c=>c.moduleIds ?? []))
assert.equal(ids.filter(id=>id.endsWith("/dist/stdlib.mjs")).length,1)
await import("./shared-bundle/entry.mjs")
`)
  run(process.execPath,"shared-vite.mjs")
  console.log("[release] Shared Pair identity and managed coroutines verified in Node and Vite",runtimeVersions)
}

checkVersion()
switch (process.argv[2]) {
  case "pack": await pack(); break
  case "verify": await verify(); break
  default: throw Error("Use scripts/npm-release.mjs pack or verify")
}
