import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { unzipSync } from "fflate"

const root = new URL("../", import.meta.url)
const digest = bytes => createHash("sha256").update(bytes).digest()

function checkClass(files, path) {
  assert.equal(Buffer.from(files[path] ?? []).subarray(0,4).toString("hex"),"cafebabe",path)
}

export function verifyWebStormPlugin(bytes, version) {
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const archive = unzipSync(bytes)
  const main = "kjs-webstorm/lib/kjs-webstorm-" + version + ".jar"
  const fir = "kjs-webstorm/lib/fir.jar"
  assert.deepEqual(Object.keys(archive).filter(name=>!name.endsWith("/")).sort(), [fir, main])
  const files = unzipSync(archive[main])
  const xml = Buffer.from(files["META-INF/plugin.xml"]).toString("utf8")
  assert.ok(xml.includes("<id>com.evil-kt.kjs.webstorm</id>"), "Unexpected WebStorm plugin ID")
  assert.ok(xml.includes("<version>"+version+"</version>"), "WebStorm plugin version mismatch")
  assert.match(xml, /<idea-version since-build="263" until-build="263\.\*"/)
  assert.doesNotMatch(xml, /appStarter|WebStormTest/)
  for (const id of ["com.intellij.xml","JavaScript","org.jetbrains.plugins.vue"]) {
    assert.ok(xml.includes("<depends>"+id+"</depends>"), "Missing dependency "+id)
  }
  assert.ok(xml.includes("<incompatible-with>org.jetbrains.kotlin</incompatible-with>"))
  for (const path of Object.keys(files).filter(name=>name.endsWith(".class"))) {
    assert.ok(path.startsWith("dev/kjs/webstorm/") && !path.includes("WebStormTest"), "Unexpected class "+path)
  }
  for (const entry of ["VueStartup", "VueInjector", "Documents", "MetadataFrontend", "Members", "Navigation", "Checks"]) {
    checkClass(files,"dev/kjs/webstorm/"+entry+".class")
  }
  for (const script of ["project.mjs","declarations.mjs"]) {
    assert.ok(files[script]?.length, "Missing "+script)
  }
  const runtime = unzipSync(archive[fir])
  const meta = ["META-INF/compiler.version","META-INF/services/org.jetbrains.kotlin.builtins.BuiltInsLoader",
    "META-INF/licenses/Apache-2.0.txt","META-INF/licenses/NOTICE.txt"]
  for (const path of meta) assert.ok(runtime[path]?.length, "Missing "+path)
  assert.equal(Buffer.from(runtime[meta[0]]).toString().trim(),"2.5.0")
  for (const path of Object.keys(runtime)) {
    if (meta.includes(path)) continue
    assert.match(path,/^org\/jetbrains\/kotlin\/(?!analysis\/api\/|light\/).+\.class$/)
  }
  for (const name of ["psi/KtFile","parsing/KotlinParserDefinition","fir/pipeline/FirUtilsKt",
    "serialization/deserialization/builtins/BuiltInsLoaderImpl","idea/highlighter/KotlinHighlightingColors"]) {
    checkClass(runtime,"org/jetbrains/kotlin/"+name+".class")
  }
}

function release() {
  const {version} = JSON.parse(readFileSync(new URL("package.json", root), "utf8"))
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const name = "kjs-webstorm-"+version+".zip"
  const zip = readFileSync(new URL("experiments/webstorm/build/distributions/"+name, root))
  verifyWebStormPlugin(zip, version)
  const sha256 = digest(zip).toString("hex")
  const out = new URL("release/", root)
  mkdirSync(out, {recursive:true})
  writeFileSync(new URL(name, out), zip)
  writeFileSync(new URL(name+".sha256", out), sha256+"  "+name+"\n")
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, "version="+version+"\nsha256="+sha256+"\n")
  }
  console.log("[release] verified", name, sha256)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) release()
