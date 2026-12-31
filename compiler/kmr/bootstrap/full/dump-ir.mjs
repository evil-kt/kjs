import { readFileSync } from "node:fs"
import { dumpIr } from "./kjs-kmr.mjs"

const paths = process.argv.slice(2)
if (!paths.length) {
  console.error("Usage: node dump-ir.mjs file.kt [more.kt ...]")
  process.exitCode = 2
} else {
  try {
    const library = readFileSync(new URL("./stdlib-headers.klib",import.meta.url)).toString("base64")
    process.stdout.write(dumpIr("main",paths,paths.map(p=>readFileSync(p,"utf8")),[library]))
  } catch (error) {
    console.error(error.message??String(error))
    process.exitCode = 1
  }
}
