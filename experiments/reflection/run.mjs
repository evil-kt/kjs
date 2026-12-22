import { compilePlugin, compileKotlin } from "../../lib/kotlin.js"
import { provision, versions } from "../../lib/toolchain.js"
import { mkdirSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { resolve, join } from "node:path"
import { verify } from "./verify.mjs"

const root = import.meta.dirname
const kotlin = process.env.KJS_REFLECT_KOTLIN || versions.kotlin
const tools = await provision({kotlin})
const work = resolve(root,"../../.kjs/reflection-"+kotlin)
const plugin = join(work,"plugin")
const service = join(plugin,"META-INF/services")
const results = []
const quick = process.argv.includes("--quick")
mkdirSync(service,{recursive:true})
await compilePlugin(join(root,"plugin"),plugin,tools)
writeFileSync(join(service,"org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar"),
  "dev.kjs.reflection.compiler.ReflectionRegistrar\n")
console.log("[reflection] compiler plugin", kotlin)
const modes = quick ? ["marked"] : ["off","schema","describe","marked","all"]
for (const mode of modes) {
  const dir = join(work,mode)
  const out = join(dir,"out")
  const files = [join(root,"runtime/Reflect.kt"),join(root,"sample/Models.kt")]
  if(mode!=="off")files.push(join(root,mode==="schema"?"schema/Document.kt":"runtime/Runtime.kt"))
  process.env.KJS_REFLECT_MODE = mode
  await compileKotlin(files,"catalog",dir,out,mode==="off"?undefined:plugin,undefined,{kind:"library",tools})
  const result=await verify(out,mode)
  results.push(result)
  console.log("[reflection]",mode,"passed",result.classes,"classes,",result.actions,"actions")
}
delete process.env.KJS_REFLECT_MODE
execFileSync(process.execPath,[join(root,"consume.mjs"),kotlin,
  join(work,"marked/out/catalog.klib"),join(work,"consumer")],{stdio:"inherit"})
const summary=join(work,quick?"quick.json":"results.json")
writeFileSync(summary,JSON.stringify({kotlin,results},null,2)+"\n")
console.table(results.map(({mode,classes,actions,klib,esm,gzip,schema})=>({mode,classes,actions,klib,esm,gzip,schema})))
console.log("[reflection] results",summary)
