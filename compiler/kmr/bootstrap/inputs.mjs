import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

// Both the seed and its descendants consume these exact input lists.
export function buildModule(root, compile, target) {
  if (!["backend", "archive"].includes(target)) throw Error("Unknown module " + target)
  const archive = target === "archive"
  const sources = join(root, archive ? "archive" : "source")
  const files = readdirSync(sources, {recursive:true}).filter(f => f.endsWith(".kt")).sort()
  const headers = join(root, "headers")
  const libs = archive ? [join(root, "stdlib-headers.klib")] :
    readdirSync(headers).filter(f => f.endsWith(".klib")).sort().map(f => join(headers, f))
  return compile(archive ? "kmr-klib" : "kjs-kmr", files, files.map(f => readFileSync(join(sources, f), "utf8")),
    libs.map(f => readFileSync(f).toString("base64")), false)
}
