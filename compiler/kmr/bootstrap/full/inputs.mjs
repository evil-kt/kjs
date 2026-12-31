import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

// Plain source text and the public metadata of external libraries are the
// entire input. Both the seed and the generated compiler use this ordering.
export function inputs(root) {
  const dir = join(root,"source")
  const paths = readdirSync(dir,{recursive:true}).filter(p=>p.endsWith(".kt")).sort()
  const sources = new Map(paths.map(p=>[p,readFileSync(join(dir,p),"utf8")]))
  const headers = join(root,"headers")
  const files = readdirSync(headers).filter(f=>f.endsWith(".klib")).sort()
  const libs = files.map(f=>new Int8Array(readFileSync(join(headers,f))))
  return {paths,sources,files,libs}
}
