import { existsSync, readFileSync, readdirSync } from "node:fs"
import { basename, dirname, join } from "node:path"

// An entry is now an ESM barrel. Check its actual declarations and
// implementations too, excluding unrelated KLIB dependencies.
export function linkedOutput(entry) {
  const suffix=entry.endsWith(".d.mts") ? ".d.mts" : ".mjs"
  const dir=join(dirname(entry),"kotlin_"+basename(entry,suffix).replaceAll("-","_"))
  const files=[entry]
  if (existsSync(dir)) for (const path of readdirSync(dir,{recursive:true}).sort()) {
    if (path.endsWith(suffix)) files.push(join(dir,path))
  }
  return files.map(path=>readFileSync(path,"utf8")).join("\n")
}
