import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

// Both the seed and its descendants consume these exact input lists.
export function buildModule(root, compile, target) {
  if (!["backend", "support"].includes(target)) throw Error("Unknown module " + target)
  const support = target === "support"
  const sources = join(root, support ? "support" : "source")
  const files = readdirSync(sources, {recursive:true}).filter(f => f.endsWith(".kt")).sort()
  const headers = join(root, "headers")
  const libs = support ? [join(root, "stdlib-headers.klib")] :
    readdirSync(headers).filter(f => f.endsWith(".klib")).sort().map(f => join(headers, f))
  return compile(support ? "kmr-support" : "kjs-kmr", files, files.map(f => readFileSync(join(sources, f), "utf8")),
    libs.map(f => readFileSync(f).toString("base64")), false)
}
