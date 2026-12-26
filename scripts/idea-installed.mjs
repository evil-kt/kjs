import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { unzipSync } from "fflate"

// Install the exact jar from the distribution. The test starter lives in a
// separate plugin classloader and can only use the production plugin via its
// dependency, as it would after Settings → Install Plugin from Disk.
export function installPlugin(zip, jar, version) {
  const entries=unzipSync(readFileSync(zip))
  assert.deepEqual(Object.keys(entries).filter(p=>!p.endsWith("/")),["kjs/lib/kjs.jar"])
  const bytes=entries["kjs/lib/kjs.jar"]
  const files=unzipSync(bytes)
  const xml=Buffer.from(files["META-INF/plugin.xml"]).toString("utf8")
  assert.ok(xml.includes("<id>dev.kjs.query</id>") && xml.includes("<version>"+version+"</version>"))
  assert.doesNotMatch(xml,/appStarter|kjsImportTest/)
  assert.ok(!Object.keys(files).some(path=>path.startsWith("org/jetbrains/kotlin/") || path.includes("ShelfStarter")))
  mkdirSync(dirname(jar),{recursive:true})
  writeFileSync(jar,bytes)
  return `<idea-plugin>
    <id>dev.kjs.installed.tests</id><name>kjs installed tests</name><version>1</version>
    <depends>dev.kjs.query</depends>
    <depends>com.intellij.java</depends>
    <depends>org.jetbrains.kotlin</depends>
    <extensions defaultExtensionNs="com.intellij">
      <appStarter id="kjsImportTest" implementation="dev.kjs.query.ShelfStarter"/>
    </extensions>
  </idea-plugin>`
}
