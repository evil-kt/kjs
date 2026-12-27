import assert from "node:assert/strict"
import { readFileSync, writeFileSync, mkdtempSync, cpSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, posix } from "node:path"
import test from "node:test"
import { unzipSync } from "fflate"
import { inspectLibrary } from "../lib/packages.js"
import { compile } from "../scripts/maven/pack.mjs"
import { signPublication, withKeyring } from "../scripts/maven/sign.mjs"
import { readPublication, repository, source, coordinate, version, klibPath } from "../scripts/maven/publication.mjs"

const root = "com/evil-kt/kjs/kjs-annotations/" + version + "/kjs-annotations-" + version
const target = "com/evil-kt/kjs/kjs-annotations-js/" + version + "/kjs-annotations-js-" + version
const temp = t => {
  const dir = mkdtempSync(join(tmpdir(), "kjs-maven-test-"))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  return dir
}

test("Maven root redirects JS API, runtime and sources to a consumable stock KLIB", async t => {
  const {files, artifacts} = readPublication()
  assert.equal(coordinate, "com.evil-kt.kjs:kjs-annotations:" + version)
  assert.equal(klibPath, target + ".klib")
  assert.equal(artifacts.length, 10)
  assert.equal(Object.keys(files).length, 50)
  for (const [id,prefix] of [["kjs-annotations",root], ["kjs-annotations-js",target]]) {
    const pom = files[prefix + ".pom"].toString()
    assert.ok(pom.includes("<groupId>com.evil-kt.kjs</groupId>"))
    assert.ok(pom.includes("<artifactId>" + id + "</artifactId>"))
    assert.ok(pom.includes("do_not_remove: published-with-gradle-metadata"))
    const sources = unzipSync(files[prefix + "-sources.jar"])
    assert.ok(readFileSync(source).equals(sources["commonMain/Annotations.kt"]))
    assert.ok(unzipSync(files[prefix + "-javadoc.jar"])["index.html"].length)
  }
  const common = JSON.parse(files[root + ".module"])
  const js = JSON.parse(files[target + ".module"])
  assert.equal(js.variants.length, 3)
  for (const variant of js.variants) {
    const redirect = common.variants.find(it => it.name === variant.name)
    assert.deepEqual(redirect.attributes, variant.attributes)
    assert.equal(posix.join(posix.dirname(root), redirect["available-at"].url), target + ".module")
    const file = variant.files[0]
    const suffix = variant.attributes["org.gradle.category"] === "documentation" ? "-sources.jar" : ".klib"
    assert.equal(posix.join(posix.dirname(target),file.url), target + suffix)
    assert.equal(file.sha256, files[target + suffix + ".sha256"].toString())
  }

  const klib = join(repository, klibPath)
  assert.equal(inspectLibrary(klib).module, "dev.kjs:kjs-annotations")
  const consumer = join(temp(t), "Consumer.kt")
  writeFileSync(consumer, `import dev.kjs.JsSignature
import dev.kjs.JsIgnore
@JsSignature("(): { title: string }")
fun book(): dynamic = js("({title:'KVUE'})")
@JsIgnore fun title(): String = book().title
`)
  await compile([consumer], "consumer", [klib])
})

test("reject changed files, extra artifacts and mismatched verification digest", t => {
  const parent = temp(t), dir = join(parent, "repository")
  cpSync(repository, dir, {recursive:true})
  cpSync(join(repository, "../repository.sha256"), join(parent, "repository.sha256"))
  assert.throws(() => readPublication(dir, "wrong"), /differs from the tested artifact/)
  writeFileSync(join(dir,"stale.jar"), "unexpected")
  assert.throws(() => readPublication(dir), /Unexpected Maven file list/)
  rmSync(join(dir,"stale.jar"))
  for (const suffix of [".module", ".pom.sha256", "-sources.jar"]) {
    const file = join(dir, root + suffix), original = readFileSync(file)
    writeFileSync(file, "changed")
    assert.throws(() => readPublication(dir), /Invalid Maven file/)
    writeFileSync(file, original)
  }
})

test("sign only Maven payloads with a disposable key and verify the final ZIP", () => {
  const release = readPublication()
  assert.throws(() => signPublication(release, {}), /SIGNING_KEY/)
  const pass = "local-test-only"
  const key = withKeyring(gpg => {
    const args = ["--passphrase-fd", "0"]
    gpg([...args, "--quick-generate-key", "kjs test <test@example.invalid>", "rsa3072", "sign", "1d"], pass + "\n")
    return gpg([...args, "--armor", "--export-secret-keys"], pass + "\n").toString()
  })
  const zip = signPublication(release, {SIGNING_KEY:key, SIGNING_PASSWORD:pass})
  const entries = unzipSync(zip)
  assert.equal(Object.keys(entries).length, 60)
  for (const file of release.artifacts) {
    assert.match(Buffer.from(entries[file + ".asc"]).toString(), /^-----BEGIN PGP SIGNATURE-----/)
    assert.ok(release.files[file].equals(entries[file]))
  }
})
