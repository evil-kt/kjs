import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { unzipSync } from "fflate"
import { checkKmrModel } from "../tool/kmr.mjs"

const pluginId = "com.evil-kt.kjs.idea"

// Validate the actual distribution rather than the build directory.
export function verifyPlugin(archive, version, {requireJavaScript=false,kmrSource}={}) {
  const entries=unzipSync(archive)
  assert.deepEqual(Object.keys(entries).filter(p=>!p.endsWith("/")),["kjs/lib/kjs.jar"])
  const bytes=entries["kjs/lib/kjs.jar"]
  const files=unzipSync(bytes)
  checkKmrModel(files,kmrSource)
  assert.ok(!Object.keys(files).some(path=>path.startsWith("dev/evilkt/kmr/k2/")),"KMR compiler bridge in IDEA")
  const xml=Buffer.from(files["META-INF/plugin.xml"]).toString("utf8")
  assert.ok(xml.includes("<id>"+pluginId+"</id>"), "Unexpected IDEA plugin ID")
  assert.ok(xml.includes("<version>"+version+"</version>"), "IDEA plugin version mismatch")
  assert.doesNotMatch(xml,/appStarter|kjsImportTest/)
  assert.ok(!Object.keys(files).some(path=>path.startsWith("org/jetbrains/kotlin/") || path.includes("ShelfStarter")))
  const required=["PackageActivity","ProjectSync","ProjectRegistrar","EditorBridge"]
  if (requireJavaScript) {
    assert.ok(files["META-INF/kjs-typescript.xml"] && xml.includes('config-file="kjs-typescript.xml"'),
      "Release plugin requires bundled JavaScript support")
    required.push("IdeaTypeScript")
  }
  for (const name of required) {
    const path="dev/kjs/query/"+name+".class"
    assert.equal(Buffer.from(files[path] ?? []).subarray(0,4).toString("hex"),"cafebabe",path)
  }
  return bytes
}

// The test starter lives in a separate plugin classloader. It can only use
// the production plugin via its dependency, as after Install Plugin from Disk.
export function installPlugin(zip, jar, version) {
  const bytes=verifyPlugin(readFileSync(zip),version)
  mkdirSync(dirname(jar),{recursive:true})
  writeFileSync(jar,bytes)
  return `<idea-plugin>
    <id>dev.kjs.installed.tests</id><name>kjs installed tests</name><version>1</version>
    <depends>${pluginId}</depends>
    <depends>com.intellij.java</depends>
    <depends>org.jetbrains.kotlin</depends>
    <extensions defaultExtensionNs="com.intellij">
      <appStarter id="kjsImportTest" implementation="dev.kjs.query.ShelfStarter"/>
    </extensions>
  </idea-plugin>`
}
