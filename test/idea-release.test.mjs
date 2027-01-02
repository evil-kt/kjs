import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import test from "node:test"
import {strToU8,zipSync} from "fflate"
import {verifyPlugin} from "../scripts/idea-installed.mjs"
import {kmrSourceStamp,kmrStamp,kmrVersion} from "../tool/kmr.mjs"

const read=path=>readFileSync(new URL("../"+path,import.meta.url))
const {version}=JSON.parse(read("package.json"))
const xml=read("idea/resources/META-INF/plugin.xml")
const js=read("idea/resources/META-INF/kjs-typescript.xml")
const release={requireJavaScript:true,kmrSource:"a".repeat(64)}
const main="dev/kjs/query/"

function archive(edit=()=>{}) {
  const files={"META-INF/plugin.xml":xml,"META-INF/kjs-typescript.xml":js}
  files[kmrStamp]=strToU8(kmrVersion)
  files[kmrSourceStamp]=strToU8("a".repeat(64))
  for(const name of ["type/KSymbol","compiler/SymbolSnapshot","compiler/OriginFlow","compiler/FlowSummary","compiler/InvocationGraph",
    "compiler/ProjectionScope","compiler/ProjectionSession","compiler/JvmMonitorKt","compiler/LookupIndex","ide/SymbolEdits"])
    files["dev/evilkt/kmr/"+name+".class"]=Buffer.from("cafebabe","hex")
  for(const name of ["PackageActivity","ProjectSync","ProjectRegistrar","EditorBridge","IdeaTypeScript"])
    files[main+name+".class"]=Buffer.from("cafebabe","hex")
  edit(files)
  return zipSync({"kjs/lib/kjs.jar":zipSync(files)})
}

test("the release plugin matches the CLI and contains JavaScript support",()=>{
  assert.ok(verifyPlugin(archive(),version,release).length)
  const oldId=archive(files=>{
    files["META-INF/plugin.xml"]=strToU8(xml.toString().replace("<id>com.evil-kt.kjs.idea</id>","<id>dev.kjs.query</id>"))
  })
  assert.throws(()=>verifyPlugin(oldId,version,release),/Unexpected IDEA plugin ID/)
  assert.throws(()=>verifyPlugin(archive(),version+"-wrong",release))
  const noJavaScript=archive(files=>delete files["META-INF/kjs-typescript.xml"])
  assert.throws(()=>verifyPlugin(noJavaScript,version,release),/JavaScript/)
  const missingClass=archive(files=>delete files[main+"IdeaTypeScript.class"])
  assert.throws(()=>verifyPlugin(missingClass,version,release),/IdeaTypeScript/)
})

test("a ZIP with a test starter, compiler classes or a broken importer cannot ship",()=>{
  assert.throws(()=>verifyPlugin(archive(f=>delete f[kmrStamp]),version,release),/KMR/)
  assert.throws(()=>verifyPlugin(archive(f=>delete f[kmrSourceStamp]),version,release),/KMR/)
  assert.throws(()=>verifyPlugin(archive(f=>f[kmrSourceStamp]=strToU8("b".repeat(64))),version,release),/KMR source digest mismatch/)
  assert.throws(()=>verifyPlugin(archive(f=>delete f["dev/evilkt/kmr/compiler/JvmMonitorKt.class"]),version,release),/KMR/)
  assert.throws(()=>verifyPlugin(archive(f=>delete f["dev/evilkt/kmr/ide/SymbolEdits.class"]),version,release),/KMR/)
  assert.throws(()=>verifyPlugin(archive(f=>{f["dev/evilkt/kmr/k2/FirSnapshots.class"]=new Uint8Array()}),version,release),/KMR/)
  for (const name of [main+"ShelfStarter.class","org/jetbrains/kotlin/Foo.class"])
    assert.throws(()=>verifyPlugin(archive(files=>{files[name]=new Uint8Array()}),version,release))
  const injected=archive(files=>{
    files["META-INF/plugin.xml"]=strToU8(xml.toString().replace("</idea-plugin>","<appStarter/></idea-plugin>"))
  })
  assert.throws(()=>verifyPlugin(injected,version,release))
  const broken=archive(files=>{files[main+"ProjectSync.class"]=new Uint8Array()})
  assert.throws(()=>verifyPlugin(broken,version,release),/ProjectSync/)
})
