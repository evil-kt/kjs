// Send only source text and KLIB declaration metadata to the running compiler.
// Emit the next compiler to stdout so the process needs no write permissions.
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { compileKotlin } from "./kjs-kmr.mjs"

const source = join(import.meta.dirname, "source")
const headers = join(import.meta.dirname, "headers")
const files = readdirSync(source, {recursive: true}).filter(f => f.endsWith(".kt")).sort()
const libraries = readdirSync(headers).filter(f => f.endsWith(".klib")).sort()
const output = compileKotlin("kjs-kmr", files, files.map(f => readFileSync(join(source, f), "utf8")),
  libraries.map(f => readFileSync(join(headers, f)).toString("base64")))
process.stdout.write(output)
