import assert from "node:assert/strict"
import { copyFileSync, mkdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { compileKotlin } from "../../lib/kotlin.js"
import { provision } from "../../lib/toolchain.js"

const kotlin = process.argv[2]
const lib = resolve(process.argv[3])
const work = resolve(process.argv[4])
const out = join(work,"out")
const dependency = join(work,"input.klib")
mkdirSync(work,{recursive:true})
copyFileSync(lib, dependency)
const tools = await provision({kotlin})
const source = join(import.meta.dirname,"sample/Consumer.kt")
await compileKotlin([source],"consumer",work,out,undefined,undefined,{
  tools, kind:"library", libraries:[...tools.libraries,dependency]
})
const consumer = await import(join(out,"consumer.mjs"))
const result = consumer.fromKotlin()
assert.equal(result,"demo.Book/Guide/9/6")
console.log("KLIB consumer passed:",result)
