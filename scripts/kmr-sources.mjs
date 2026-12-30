import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { kmrVersion } from "../tool/kmr.mjs"

// The KMR source tree and our snapshot have the same layout. Select the
// common fragments for symbols, projection, flow, lookup and editing plus
// their dependencies. No Gradle build directory or generated inputs needed.
export const bundled = resolve(import.meta.dirname,"../vendor/kmr")
const commonRoots = ["type","compiler/model","compiler/analysis","compiler/flow","compiler/lookup",
  "compiler/symbols","compiler/projection","compiler/session","platform/sync","ide/editing"]
const jvm = [
  "platform/sync/src/jvmMain/kotlin/dev/evilkt/kmr/compiler/JvmMonitor.kt",
  "compiler/k2/src/main/kotlin/dev/evilkt/kmr/k2/FirSnapshots.kt"
]
const lock = "kmr.lock.json"

export function selectedKmrSources() {
  const home = process.env.KMR_HOME
  return readKmrSources(home || bundled,!home)
}

export function readKmrSources(root, pinned = true) {
  root = realpathSync(root)
  const common = []
  for (const name of commonRoots) {
    const dir = name + "/src/commonMain/kotlin"
    const paths = readdirSync(join(root,dir),{recursive:true})
      .filter(path=>path.endsWith(".kt")).map(path=>dir+"/"+path.replaceAll("\\","/"))
    if (!paths.length) throw Error("Missing KMR fragment " + name)
    common.push(...paths)
  }
  common.sort()
  const files = new Map()
  const hash = createHash("sha256")
  for (const path of ["LICENSE",...common,...jvm]) {
    const file = join(root,path)
    if (!lstatSync(file).isFile() || realpathSync(file)!==file) throw Error("Invalid KMR source: "+path)
    const bytes = readFileSync(file)
    hash.update(path).update("\0").update(String(bytes.length)).update("\0").update(bytes)
    files.set(path,bytes)
  }
  const sha256 = hash.digest("hex")
  if (pinned) {
    const expected = JSON.parse(readFileSync(join(root,lock),"utf8"))
    if (expected.version!==kmrVersion || expected.sha256!==sha256)
      throw Error("KMR source snapshot does not match "+lock+". Restore the pinned sources or set KMR_HOME to a development checkout.")
  }
  return {files,common,jvm,sha256}
}

// Explicit maintenance command. Never write to the upstream checkout.
export function syncKmr(root, dest=bundled) {
  if (!root) throw Error("Usage: npm run sync:kmr -- <KMR checkout>")
  const source = readKmrSources(root,false)
  if (existsSync(dest)) {
    if (realpathSync(root)===realpathSync(dest)) throw Error("KMR source and destination must differ")
    const previous = readKmrSources(dest,false)
    if (previous.sha256!==JSON.parse(readFileSync(join(dest,lock),"utf8")).sha256)
      throw Error("KMR snapshot has local changes. Preserve them before syncing.")
    for (const path of previous.files.keys()) if (!source.files.has(path)) rmSync(join(dest,path))
  }
  for (const [path,bytes] of source.files) {
    mkdirSync(dirname(join(dest,path)),{recursive:true})
    writeFileSync(join(dest,path),bytes)
  }
  writeFileSync(join(dest,lock),JSON.stringify({
    repository:"https://github.com/evil-kt/kmr",version:kmrVersion,sha256:source.sha256
  },null,2)+"\n")
  return readKmrSources(dest)
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const {common,jvm,sha256}=syncKmr(process.argv[2] || process.env.KMR_HOME)
  console.log("[kmr] synchronized",common.length,"common and",jvm.length,"JVM sources",sha256)
}
