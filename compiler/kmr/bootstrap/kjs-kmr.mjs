// Node host adapter for the JS compiler. The generated backend takes a
// native Map and passes opaque library handles to the frontend.
import { compileToEsm } from "./backend.mjs"
import { readArchive } from "./archive.mjs"

export function compileKotlin(module, paths, texts, libraries = [], callMain = false) {
  if (!paths.length || paths.length !== texts.length) throw Error("Expected one text per source")
  const sources = new Map()
  for (const [i, path] of paths.entries()) {
    if (sources.has(path)) throw Error("Duplicate Kotlin source " + path)
    sources.set(path, texts[i])
  }
  const decoded = libraries.map(library => readArchive(new Int8Array(Buffer.from(library, "base64"))))
  return compileToEsm(sources, module, decoded, callMain)
}
