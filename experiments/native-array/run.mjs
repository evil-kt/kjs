import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { provision } from "../../lib/toolchain.js"
import { compileKotlin } from "../../lib/kotlin.js"

const tools = await provision({ runtime:"managed", projection:false, upstreamStdlib:true })
mkdirSync(resolve(import.meta.dirname,"../../.kjs"),{recursive:true})
const work = mkdtempSync(resolve(import.meta.dirname,"../../.kjs/native-array-"))
const output = join(work,"js")
await compileKotlin([join(import.meta.dirname,"NativeArrayList.kt")],"probe",work,output,undefined,undefined,{tools})
const path = join(output,"probe.mjs")
const {sample,inspect,mutate} = await import(pathToFileURL(path))
const value = sample()
console.log(path, inspect(value))
assert.match(readFileSync(path,"utf8"),/class NativeArrayList extends Array/)
assert(Array.isArray(value) && value instanceof Array)
assert.equal(Object.getPrototypeOf(Object.getPrototypeOf(value)),Array.prototype)
assert.equal(value.indexOf,Array.prototype.indexOf)
assert.equal(value.push("push"),2)
mutate(value)
assert.deepEqual([...value],["new"])
assert.equal(inspect(value),"true,true,true,true,true")
console.log("Native array probe passed")
