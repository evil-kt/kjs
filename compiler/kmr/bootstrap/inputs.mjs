import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

// Both the seed and its descendants consume the same input lists.
// The parser and builtins must never see the seed frontend's KLIB.
export function buildModule(root, compile, target) {
  const setup = {
    backend: ["kjs-kmr", "source"],
    support: ["kmr-support", "support"],
    parser: ["kmr-syntax", "parser"],
  }
  if (!Object.hasOwn(setup,target)) throw Error("Unknown module " + target)
  const [module,dir] = setup[target]
  const sources = join(root,dir)
  const files = readdirSync(sources, {recursive:true}).filter(f => f.endsWith(".kt")).sort()
  const headers = join(root, "headers")
  const libs = target === "support" ? [join(root, "stdlib-headers.klib")] :
    readdirSync(headers).filter(f => f.endsWith(".klib") && (target === "backend" || f !== "kmr-frontend.klib"))
      .sort().map(f => join(headers, f))
  return compile(module, files, files.map(f => readFileSync(join(sources, f), "utf8")),
    libs.map(f => readFileSync(f).toString("base64")), false)
}
