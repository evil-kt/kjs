// The published surface is a single Kotlin/JS annotations library. The root
// module describes the KMP variants. Only the JS variant contains a KLIB.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { unzipSync, zipSync } from "fflate"

export const root = realpathSync(resolve(import.meta.dirname, "../.."))
const read = file => readFileSync(join(root, "packages/annotations", file), "utf8")
const pkg = JSON.parse(read("package.json"))
export const {groupId:group, artifactId:name, klibName} = pkg.maven
// Preserve the first published pair when rebuilding the 0.0.5 checkout.
// All subsequent releases take their only version from the CLI manifest.
export function annotationVersion(kjsVersion) {
  return kjsVersion === "0.0.5" ? "0.0.1" : kjsVersion
}
export const version = annotationVersion(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version)
export const lock = JSON.parse(read("compiler.lock.json"))
export const js = name + "-js"
export const coordinate = [group, name, version].join(":")
export const source = join(root, "tool/annotations/Annotations.kt")
export const output = join(root, "release/maven")
export const repository = join(output, "repository")
export const bundleName = name + "-" + version + ".zip"
const home = "https://github.com/evil-kt/kjs"
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
assert.match(version, stable)
assert.match(lock.kotlin, stable)
assert.match(group, /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/)
assert.match(name, /^[a-z][a-z0-9-]+$/)
assert.equal(pkg.license, "Apache-2.0")
assert.match(pkg.description, /^[^<>&]+$/)

const prefix = id => id + "-" + version
const path = (id, suffix) => [group.replaceAll(".", "/"), id, version, prefix(id) + suffix].join("/")
export const klibPath = path(js, ".klib")
export const digest = (data, algorithm = "sha256") => createHash(algorithm).update(data).digest("hex")
export const algorithms = ["md5", "sha1", "sha256", "sha512"]
const json = value => Buffer.from(JSON.stringify(value, null, 2) + "\n")

function jar(entries) {
  return zipSync({
    "META-INF/MANIFEST.MF": Buffer.from("Manifest-Version: 1.0\r\n\r\n"),
    "META-INF/LICENSE": readFileSync(join(root, "LICENSE")),
    ...entries
  }, {mtime:new Date(2000, 0, 1)})
}

function pom(id) {
  const target = id === js
  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <!-- do_not_remove: published-with-gradle-metadata -->
  <modelVersion>4.0.0</modelVersion>
  <groupId>${group}</groupId>
  <artifactId>${id}</artifactId>
  <version>${version}</version>
  <packaging>${target ? "klib" : "jar"}</packaging>
  <name>${id}</name>
  <description>${pkg.description}</description>
  <url>${home}</url>
  <licenses><license><name>Apache License, Version 2.0</name><url>https://www.apache.org/licenses/LICENSE-2.0.txt</url></license></licenses>
  <developers><developer><id>evil-kt</id><name>evil-kt contributors</name><url>https://github.com/evil-kt</url></developer></developers>
  <scm>
    <connection>scm:git:${home}.git</connection>
    <developerConnection>scm:git:ssh://git@github.com/evil-kt/kjs.git</developerConnection>
    <url>${home}</url>
  </scm>
  <dependencies><dependency>
    <groupId>org.jetbrains.kotlin</groupId>
    <artifactId>${target ? "kotlin-stdlib-js" : "kotlin-stdlib"}</artifactId>
    <version>${lock.kotlin}</version>
    <scope>${target ? "compile" : "runtime"}</scope>
  </dependency></dependencies>
</project>
`
}

function metadataJar() {
  return jar({"META-INF/kotlin-project-structure-metadata.json":json({
    projectStructure:{
      formatVersion:"0.3.3", isPublishedAsRoot:"true",
      variants:["jsApiElements","jsRuntimeElements"].map(name => ({name, sourceSet:["commonMain"]})),
      sourceSets:[{name:"commonMain", dependsOn:[], moduleDependency:[], binaryLayout:"klib"}]
    }
  })})
}

// Gradle Module Metadata 1.1. Each root JS variant redirects to the same
// variant in the target module, which identifies its owner as the root.
function modules(emit, klib, sources) {
  const at = module => ({group, module, version, url:"../../" + module + "/" + version + "/" + prefix(module) + ".module"})
  const common = {"org.gradle.jvm.environment":"non-jvm", "org.jetbrains.kotlin.platform.type":"common"}
  const platform = {...common, "org.jetbrains.kotlin.platform.type":"js", "org.jetbrains.kotlin.js.compiler":"ir"}
  const library = {"org.gradle.category":"library"}
  const docs = {"org.gradle.category":"documentation", "org.gradle.docstype":"sources", "org.gradle.dependency.bundling":"external"}
  const stdlib = {group:"org.jetbrains.kotlin", module:"kotlin-stdlib", version:{requires:lock.kotlin}}
  function variant(name, attrs, kind, usage, file) {
    const attributes = {...attrs, ...kind, "org.gradle.usage":usage}
    return {name, attributes, dependencies:kind === library ? [stdlib] : undefined, files:[file]}
  }
  const binary = emit(js, ".klib", klib)
  const variants = [
    variant("jsApiElements-published", platform, library, "kotlin-api", binary),
    variant("jsRuntimeElements-published", platform, library, "kotlin-runtime", binary),
    variant("jsSourcesElements-published", platform, docs, "kotlin-runtime", emit(js, "-sources.jar", sources))
  ]
  const attributes = {"org.gradle.status":"release"}
  emit(js, ".module", json({formatVersion:"1.1", component:{...at(name), attributes}, variants}))
  emit(name, ".module", json({
    formatVersion:"1.1", component:{group, module:name, version, attributes},
    variants:[
      variant("metadataApiElements", common, library, "kotlin-metadata", emit(name, ".jar", metadataJar())),
      variant("metadataSourcesElements", common, docs, "kotlin-runtime", emit(name, "-sources.jar", sources)),
      ...variants.map(({name,attributes}) => ({name, attributes, "available-at":at(js)}))
    ]
  }))
}

export function publication(klib) {
  const entries = unzipSync(klib)
  const manifest = Buffer.from(entries["default/manifest"]).toString().split(/\r?\n/)
  for (const line of ["builtins_platform=JS", "compiler_version=" + lock.kotlin, "unique_name=" + klibName.replace(":", "\\:")])
    assert.ok(manifest.includes(line), "Unexpected KLIB manifest, expected " + line)
  assert.ok(Object.keys(entries).some(key => key.startsWith("default/linkdata/package_dev.kjs/") && key.endsWith(".knm")), "Missing dev.kjs metadata")
  const files = {}
  const artifacts = []
  function emit(id, suffix, content) {
    const key = path(id, suffix)
    const data = Buffer.from(content)
    const filename = prefix(id) + suffix
    artifacts.push(key)
    files[key] = data
    const record = {name:filename, url:filename, size:data.length}
    for (const alg of algorithms) {
      record[alg] = digest(data, alg)
      files[key + "." + alg] = Buffer.from(record[alg])
    }
    return record
  }
  const sources = jar({"commonMain/Annotations.kt":readFileSync(source)})
  const documentation = jar({"index.html":Buffer.from(read("index.html"))})
  for (const id of [name, js]) {
    emit(id, ".pom", pom(id))
    emit(id, "-javadoc.jar", documentation)
  }
  modules(emit, klib, sources)
  const hash = digest(json(Object.keys(files).sort().map(key => [key, digest(files[key])])))
  return {files, artifacts, hash}
}

// Check the exact tree before signing. Recreate descriptors and checksums from
// the tested KLIB and current sources, then sign only the in-memory snapshot.
export function readPublication(directory = repository, expectedHash) {
  assert.ok(lstatSync(directory).isDirectory(), "Invalid Maven repository")
  const paths = []
  for (const item of readdirSync(directory, {recursive:true, withFileTypes:true})) {
    if (item.isDirectory()) continue
    assert.ok(item.isFile(), "Unexpected link or special file in Maven repository")
    paths.push(relative(directory, join(item.parentPath, item.name)).split(sep).join("/"))
  }
  const result = publication(readFileSync(join(directory, klibPath)))
  assert.deepEqual(paths.sort(), Object.keys(result.files).sort(), "Unexpected Maven file list")
  for (const [key, bytes] of Object.entries(result.files)) {
    assert.ok(bytes.equals(readFileSync(join(directory, key))), "Invalid Maven file " + key)
  }
  assert.equal(result.hash, readFileSync(join(directory, "../repository.sha256"), "utf8").trim(), "Maven build changed")
  if (expectedHash !== undefined) assert.equal(result.hash, expectedHash, "Maven build differs from the tested artifact")
  return result
}
