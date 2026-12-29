import { unzipSync, strFromU8 } from "fflate"

export const kmrVersion = "0.1.0-kjs.5-SNAPSHOT"
export const kmrJar = "lib/kjs-kmr.jar"
export const kmrStamp = "META-INF/kjs-kmr.version"
export const kmrClass = /^dev\/evilkt\/kmr\/(?:compiler|type|ide|k2)\/[A-Za-z0-9_$-]+\.class$/

export function checkKmrModel(files) {
  if (strFromU8(files[kmrStamp] ?? new Uint8Array()) !== kmrVersion) throw Error("Incompatible KMR model")
  for (const type of ["type/KSymbol", "compiler/SymbolSnapshot", "compiler/OriginFlow", "compiler/FlowSummary",
    "compiler/InvocationGraph", "compiler/ProjectionScope", "compiler/ProjectionSession", "compiler/LookupIndex", "ide/SymbolEdits"]) {
    const bytes = files["dev/evilkt/kmr/"+type+".class"]
    if (!bytes || Buffer.from(bytes.subarray(0,4)).toString("hex") !== "cafebabe")
      throw Error("Missing KMR class "+type)
  }
}

// The project language classloader never receives KMR, compiler classes or IDE services.
export function kmrFiles(bytes) {
  const files = unzipSync(bytes)
  for (const [path,data] of Object.entries(files)) {
    if (path === kmrStamp) continue
    if (!kmrClass.test(path) || Buffer.from(data.subarray(0,4)).toString("hex") !== "cafebabe")
      throw Error("Unexpected KMR entry: "+path)
  }
  checkKmrModel(files)
  if (!files["dev/evilkt/kmr/k2/FirSnapshots.class"]) throw Error("Missing KMR K2 bridge")
  return files
}
