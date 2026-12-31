// Node host adapter for the JS compiler. The generated backend takes a
// native Map and passes opaque library handles to the frontend.
import { compileToEsm } from "./backend.mjs"

export function compileKotlin(module, paths, texts, libraries = [], callMain = false) {
  if (!paths.length || paths.length !== texts.length) throw Error("Expected one text per source")
  const sources = new Map()
  for (const [i, path] of paths.entries()) {
    if (sources.has(path)) throw Error("Duplicate Kotlin source " + path)
    sources.set(path, texts[i])
  }
  return compileToEsm(sources, module, libraries, callMain)
}
