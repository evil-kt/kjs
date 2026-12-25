// Package the verified KLIB for inline builds so npm users do not need
// Kotlin's source tree or a second network connection to GitHub.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { nativeKey, nativeFile } from "../lib/native-stdlib.js"
import { provision } from "../lib/toolchain.js"

const {stdlib} = await provision({runtime:"managed",projection:false})
const base = join(import.meta.dirname,"../compiler/stdlib/dist")
const output = join(base,nativeKey)
mkdirSync(base,{recursive:true})
const files = [nativeFile,"sha256"]
const ready = () => files.every(name => existsSync(join(output,name)) &&
  readFileSync(join(dirname(stdlib),name)).equals(readFileSync(join(output,name))))
if (!ready()) {
  // Never truncate a KLIB another pack process is reading. Stage outside
  // the directory selected by npm's files list, then publish both files.
  const staging = mkdtempSync(join(import.meta.dirname,".stdlib-"))
  try {
    for (const name of files) copyFileSync(join(dirname(stdlib),name),join(staging,name))
    try { renameSync(staging,output) }
    catch (error) { if (!ready()) throw error }
  } finally { rmSync(staging,{recursive:true,force:true}) }
}
for (const file of readdirSync(base)) {
  if (file!==nativeKey && /^[a-f0-9]{64}$/.test(file)) rmSync(join(base,file),{recursive:true,force:true})
}
