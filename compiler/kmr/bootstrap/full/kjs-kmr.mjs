import { compileModule, dumpModule } from "./compiler.mjs"

function inputs(module,paths,texts,libraries) {
  if (!paths.length || paths.length !== texts.length) throw Error("Expected one text per source")
  const sources = new Map()
  for (const [i, path] of paths.entries()) {
    if (sources.has(path)) throw Error("Duplicate Kotlin source " + path)
    sources.set(path,texts[i])
  }
  const deps = libraries.map(s=>new Int8Array(Buffer.from(s,"base64")))
  return [sources,module,deps]
}

export function compileKotlin(module,paths,texts,libraries=[],callMain=false) {
  return compileModule(...inputs(module,paths,texts,libraries),callMain)
}
export function dumpIr(module,paths,texts,libraries=[]) {
  return dumpModule(...inputs(module,paths,texts,libraries))
}
