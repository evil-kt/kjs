import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"

const repo = resolve(import.meta.dirname, "..")
test("install hook initializes a direct app once, supports pinned versions and ignores indirect installs", t => {
  const base = mkdtempSync(join(tmpdir(), "kjs-install-"))
  t.after(() => rmSync(base, {recursive:true,force:true}))
  const npm = (cwd, args, env = {}) => execFileSync("npm", [...args, "--no-audit", "--no-fund"], {
    cwd, encoding:"utf8", env:{...process.env, ...env}, stdio:["ignore","pipe","pipe"]
  })
  const version = JSON.parse(readFileSync(join(repo,"package.json"))).version
  npm(repo,["pack","--silent","--pack-destination",base])
  const tar = join(base,"evil-kt-kjs-"+version+".tgz")
  const create = name => {
    const dir = join(base,name)
    mkdirSync(dir)
    writeFileSync(join(dir,"package.json"),JSON.stringify({name,version:"0.0.1",private:true}))
    return dir
  }
  const project = create("demo")
  const file = join(project,"kotlin.json")
  const flags = ["--foreground-scripts","--ignore-scripts=false"]
  const log = npm(project,["install", "-D", tar, ...flags],{KJS_PLATFORM:"node",KJS_KOTLIN_VERSION:"2.4.21"})
  assert.match(log,/Kotlin 2\.4\.21 ready/)
  const config = JSON.parse(readFileSync(file))
  assert.equal(config.$schema,"./node_modules/@evil-kt/kjs/schemas/kotlin.schema.json")
  assert.equal(config.platform,"node")
  assert.equal(config.compilerOptions.version,"2.4.21")
  assert.ok(existsSync(join(project,config.$schema)))
  const previous = '{"platform":"kotlin","compilerOptions":{"version":"2.5.0"}}\n'
  writeFileSync(file,previous)
  const reinstall = npm(project,["ci",...flags],{KJS_PLATFORM:"node",KJS_KOTLIN_VERSION:"2.4.21"})
  assert.match(reinstall,/Kotlin 2\.5\.0 ready/)
  assert.equal(readFileSync(file,"utf8"),previous)
  const carrier = create("carrier")
  writeFileSync(join(carrier,"package.json"),JSON.stringify({name:"carrier",version:"1.0.0",dependencies:{"@evil-kt/kjs":"file:"+tar}}))
  npm(carrier,["pack","--silent","--pack-destination",base])
  const indirect = create("indirect")
  npm(indirect,["install",join(base,"carrier-1.0.0.tgz"),...flags])
  assert.ok(existsSync(join(indirect,"node_modules/@evil-kt/kjs")))
  assert.ok(!existsSync(join(indirect,"kotlin.json")))
  const manual = create("manual")
  npm(manual,["install",tar,"--ignore-scripts"])
  assert.ok(!existsSync(join(manual,"kotlin.json")))
  execFileSync(process.execPath,[join(manual,"node_modules/@evil-kt/kjs/bin/kjs.mjs"),"init"],{cwd:manual})
  assert.deepEqual(JSON.parse(readFileSync(join(manual,"kotlin.json"))).platform,["kotlin","es"])
})
