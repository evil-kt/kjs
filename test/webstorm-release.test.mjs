import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { strToU8, zipSync } from "fflate"
import { verifyWebStormPlugin } from "../scripts/webstorm-release.mjs"

const read = path => readFileSync(new URL("../"+path, import.meta.url), "utf8")
const { version } = JSON.parse(read("package.json"))
const descriptor = read("experiments/webstorm/src/main/resources/META-INF/plugin.xml")
  .replace("<idea-plugin>", "<idea-plugin><version>"+version+"</version>")
const code = Buffer.from("cafebabe", "hex")

function archive(edit = ()=>{}) {
  const plugin = {"META-INF/plugin.xml": strToU8(descriptor), "project.mjs": code, "declarations.mjs": code}
  const runtime = {
    "META-INF/compiler.version": strToU8("2.5.0"),
    "META-INF/services/org.jetbrains.kotlin.builtins.BuiltInsLoader": strToU8("loader"),
    "META-INF/licenses/Apache-2.0.txt": strToU8("license"),
    "META-INF/licenses/NOTICE.txt": strToU8("notice"),
  }
  for (const name of ["VueStartup","VueInjector","Documents","MetadataFrontend","Members","Navigation","Checks"])
    plugin["dev/kjs/webstorm/"+name+".class"] = code
  for (const name of ["psi/KtFile","parsing/KotlinParserDefinition","fir/pipeline/FirUtilsKt",
    "serialization/deserialization/builtins/BuiltInsLoaderImpl","idea/highlighter/KotlinHighlightingColors"])
    runtime["org/jetbrains/kotlin/"+name+".class"] = code
  edit(plugin, runtime)
  return zipSync({
    ["kjs-webstorm/lib/kjs-webstorm-"+version+".jar"]: zipSync(plugin),
    "kjs-webstorm/lib/fir.jar": zipSync(runtime)
  })
}

test("WebStorm release requires the matching preview descriptor, entry points and Node resources", ()=>{
  verifyWebStormPlugin(archive(),version)
  assert.throws(()=>verifyWebStormPlugin(archive(p=>{
    p["META-INF/plugin.xml"]=strToU8(descriptor.replace("<id>com.evil-kt.kjs.webstorm</id>","<id>dev.kjs.vue</id>"))
  }),version), /Unexpected WebStorm plugin ID/)
  assert.throws(()=>verifyWebStormPlugin(archive(p=>{
    p["META-INF/plugin.xml"]=strToU8(descriptor.replace(version,"0.1.0-local"))
  }),version), /version mismatch/)
  for (const name of ["declarations.mjs","project.mjs","dev/kjs/webstorm/VueInjector.class"]) {
    assert.throws(()=>verifyWebStormPlugin(archive(p=>delete p[name]),version))
  }
  assert.throws(()=>verifyWebStormPlugin(archive(p=>{p["dev/kjs/webstorm/WebStormTest.class"]=code}),version))
})

test("WebStorm release rejects missing attribution and leaked IDE, compiler API or Rider classes", ()=>{
  for (const name of ["META-INF/licenses/Apache-2.0.txt","META-INF/licenses/NOTICE.txt",
    "META-INF/services/org.jetbrains.kotlin.builtins.BuiltInsLoader","org/jetbrains/kotlin/psi/KtFile.class"]) {
    assert.throws(()=>verifyWebStormPlugin(archive((p,r)=>delete r[name]),version))
  }
  for (const name of ["com/intellij/Platform","dev/dotktr/Bridge","org/jetbrains/kotlin/analysis/api/KaSession"]) {
    assert.throws(()=>verifyWebStormPlugin(archive((p,r)=>{r[name+".class"]=code}),version))
  }
})
