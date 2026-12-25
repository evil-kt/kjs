// A separate IDEA home tree is visible only to the kjs launch. Share unchanged
// installation files read-only by reference. Never open installed jars for writing.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { unzipSync, zipSync } from "fflate"
import { compilePlugin } from "../lib/kotlin.js"
import { provision, cacheRoot } from "../lib/toolchain.js"
const cache = join(cacheRoot,"idea")

const here = import.meta.dirname
const names = ["common","fir"].map(id => "intellij.libraries.kotlinc.kotlin.compiler." + id + ".jar")

function mirror(from, to, omit) {
  mkdirSync(to,{recursive:true})
  for (const name of readdirSync(from)) {
    if (!omit.includes(name)) symlinkSync(join(from,name),join(to,name))
  }
}

export async function sandboxHome(home, build) {
  if (!build.startsWith("263.")) throw Error("Expected IDEA 2026.3")
  const lib = join(home,"plugins/Kotlin/lib")
  const originals = names.map(n=>join(lib,n))
  const files = [join(here,"../compiler/overlay/Overlay.kt")]
  const key = createHash("sha256").update(home).update(build)
  for (const f of [...originals,...files,import.meta.filename]) key.update(readFileSync(f))
  const dest = join(cache,"home-"+key.digest("hex").slice(0,16))
  const result = join(dest,"Contents")
  if (existsSync(result)) return result
  mkdirSync(cache,{recursive:true})
  const stage = mkdtempSync(join(cache,"sandbox-"))
  try {
    const tools = await provision({runtime:"managed"})
    const writer = join(stage,"writer")
    await compilePlugin(files,writer,tools)
    const overlay = join(stage,"overlay")
    execFileSync(tools.java,["-cp",[writer,...originals,...tools.compiler].join(delimiter),
      "dev.kjs.compiler.OverlayKt",overlay,"--idea",...originals],{stdio:"inherit"})
    const local = join(stage,"Contents")
    mirror(home,local,["plugins"])
    mirror(join(home,"plugins"),join(local,"plugins"),["Kotlin"])
    mirror(join(home,"plugins/Kotlin"),join(local,"plugins/Kotlin"),["lib"])
    const target = join(local,"plugins/Kotlin/lib")
    mirror(lib,target,names)
    const patches = new Set(readdirSync(overlay,{recursive:true})
      .filter(file=>file.endsWith(".class")).map(file=>file.replaceAll("\\","/")))
    if (!patches.size) throw Error("No kjs compiler hooks were generated")
    for (const [index,name] of names.entries()) {
      const entries = unzipSync(readFileSync(originals[index]))
      // JetBrains' optional index contains offsets into the original zip.
      delete entries.__index__
      // Overlay.kt verifies the descriptors and is the only list of classes.
      for (const path of patches) {
        if (!Object.hasOwn(entries,path)) continue
        entries[path] = readFileSync(join(overlay,path))
        patches.delete(path)
      }
      writeFileSync(join(target,name),zipSync(entries,{level:0,mtime:new Date(2000,0,1)}),{flag:"wx"})
    }
    if (patches.size) throw Error("No matching IDEA compiler classes for "+[...patches].join(", "))
    try { renameSync(stage,dest) } catch (err) { if (!existsSync(result)) throw err }
    console.log("[kjs] isolated IDEA compiler",result)
    return result
  } finally { rmSync(stage,{recursive:true,force:true}) }
}
