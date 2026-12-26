import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import test from "node:test"
import { consumer } from "./consumer.mjs"

test("PRE-01 empty project uses only the packed CLI and reports mixed-language errors",t=>{
  const direct=consumer(t)
  direct.install(true)
  const initial=direct.read("kotlin.json")
  assert.deepEqual(JSON.parse(initial).platform,["kotlin","es"])
  direct.kjs("init","--platform","none")
  assert.equal(direct.read("kotlin.json"),initial)
  const {write,read,install,kjs,run,path}=consumer(t)
  install()
  assert.ok(!existsSync(path("kotlin.json")))
  kjs("init")
  kjs("setup")
  assert.equal(read("kotlin.json"),initial)
  const example=read("node_modules/@evil-kt/kjs/README.md").split("```kotlin\n")[1].split("```")[0]
  write("src/Book.kt",example)
  kjs("check")
  kjs("compile")
  assert.equal(run("--input-type=module","-e",
    'import {current} from "./.kjs/current/app.mjs";console.log(current().title)').trim(),"海风来信")
  const code='import {current} from "./Book.kt"\nexport const title: string=current().title\n'
  write("src/main.ts",code)
  write("src/read.js",code.replace(": string",""))
  write("kotlin.json",{...JSON.parse(initial),output:{dir:"dist"}})
  kjs("check")
  assert.ok(!existsSync(path("dist")))
  kjs("compile")
  const before=read("dist/app.mjs")
  write("src/main.ts",code.replace("current().title","current().email"))
  assert.throws(()=>kjs("check"),e=>e.status!==0 && /main\.ts\(2,\d+\).*TS2339.*email/.test(e.stderr) && !e.stderr.includes("TS2318"))
  assert.equal(read("dist/app.mjs"),before)
  write("src/main.ts",code)
  kjs("check")
  assert.equal(read("dist/app.mjs"),before)
  assert.ok(!existsSync(path("tsconfig.json")))
})
