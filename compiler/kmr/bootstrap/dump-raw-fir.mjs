import { readFileSync } from "node:fs"
import { dumpRawFir, RawFirBuilder } from "./parser.mjs"

const paths = process.argv.slice(2)
if (!paths.length) {
  console.error("Usage: node dump-raw-fir.mjs file.kt [more.kt ...]")
  process.exitCode = 2
}
for (const path of paths) {
  try {
    const file = new RawFirBuilder().build(path, readFileSync(path,"utf8"))
    process.stdout.write("FILE " + path + "\n" + dumpRawFir(file))
  } catch (error) {
    console.error(error.message ?? String(error))
    process.exitCode = 1
  }
}
