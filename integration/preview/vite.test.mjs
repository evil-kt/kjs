import assert from "node:assert/strict"
import { existsSync, rmSync } from "node:fs"
import test from "node:test"
import { consumer } from "./consumer.mjs"

for (const references of [false,true]) test("PRE-02 Vite Vue TS project "+(references?"with references":"without references"),t=>{
  const {path,write,read,install,kjs,run}=consumer(t,{dependencies:{
    typescript:"6.0.3",vite:"8.4.4",vue:"3.5.44","@vitejs/plugin-vue":"6.1.2"}})
  const tsconfig=references?"tsconfig.app.json":"tsconfig.json"
  const config={compilerOptions:{moduleResolution:"bundler",module:"ESNext",target:"ES2022",noEmit:true,strict:true,
    skipLibCheck:true,types:["vite/client"],paths:{"@/*":["./src/*"]}},include:["src"]}
  write(tsconfig,config)
  if (references) write("tsconfig.json",{files:[],references:[{path:"./tsconfig.app.json"}]})
  write("vite.config.mjs",`import vue from "@vitejs/plugin-vue"
import {kotlinJs} from "@evil-kt/kjs/vite"
import {fileURLToPath} from "node:url"
export default {plugins:[vue(),kotlinJs(),{name:"verify",configResolved(c){
  if(c.plugins.filter(p=>p.name==="kjs:kotlin-js").length!==1)throw Error("duplicate plugin")
}}],resolve:{alias:{"@":fileURLToPath(new URL("./src",import.meta.url))}},
build:{lib:{entry:"src/main.ts",formats:["es"],fileName:()=>"app.mjs"}}}`)
  write("src/state.ts",'import {ref} from "vue"; const n=ref(0);export function next(){return ++n.value}')
  write("src/barrel.ts",'export {next} from "./state"')
  write("src/Book.kt",'import local.api.create\nimport local.barrel.next\nclass Book(val title:String)\nfun current():Book=create()\nfun count():Int=next().toInt()')
  write("src/api.ts",'import {Book} from "./Book.kt";import {next} from "./state";export function create():Book{return new Book("Vue"+next())}')
  write("src/main.ts",'import {Book,current} from "virtual:kotlin";import {Book as Direct,count} from "./Book.kt";import {next} from "@/barrel"; export function read(){const b=current();return [b instanceof Book,Book===Direct,b.title,count(),next()]}')
  write("kotlin.json",{platform:"browser",typescript:{config:tsconfig}})
  install()
  assert.ok(!existsSync(path(".kjs")))
  Object.assign(config.compilerOptions,{allowArbitraryExtensions:true,rootDirs:[".","./.kjs/ts/app/current/kt"]})
  config.compilerOptions.paths["virtual:kotlin"]=["./.kjs/ts/app/current/app.d.mts"]
  write(tsconfig,config)
  const before=read(tsconfig)
  const tsc=()=>run(path("node_modules/.bin/tsc"),references?"-b":"--noEmit")
  const verify=()=>assert.deepEqual(JSON.parse(run("--input-type=module","-e",'import {read} from "./dist/app.mjs";console.log(JSON.stringify(read()))')),[true,true,"Vue1",2,3])
  for (const native of [true,false]) {
    rmSync(path(".kjs"),{recursive:true,force:true})
    kjs("types")
    tsc()
    if(native) run(path("node_modules/.bin/vite"),"build")
    else kjs("vite","build")
    verify()
    assert.equal(read(tsconfig),before)
  }
})
