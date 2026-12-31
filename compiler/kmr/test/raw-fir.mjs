import { strict as assert } from "node:assert"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { strFromU8, unzipSync } from "fflate"
import { observeRawFir } from "../build/compiler/kjs-kmr.mjs"

const root = resolve(import.meta.dirname,"..")
const home = resolve(process.env.KMR_HOME || join(root,"../../../kmr"))
const archive = resolve(process.env.KMR_IR_SOURCES || join(home,"compiler/ir/build/distributions/kmr-ir-common.zip"))
const full = process.argv.includes("--full")
const raw = join(root,full?"build/full":"build/bootstrap-js")
const program = full?"compiler.mjs":"parser.mjs"
const zip = unzipSync(readFileSync(archive))
const paths = Object.keys(zip).filter(p=>p.startsWith("commonMain/") && p.endsWith(".kt")).sort()
assert.ok(paths.length > 0)
const code = `
  import { createInterface } from "node:readline"
  import { RawFirBuilder, dumpRawFir } from "./${program}"
  for await (const line of createInterface({ input:process.stdin })) {
    const [path,text] = JSON.parse(line)
    try {
      const fir = new RawFirBuilder().build(path,text)
      console.log(JSON.stringify({path, dump:dumpRawFir(fir)}))
    } catch (error) {
      console.log(JSON.stringify({path, error:String(error)}))
    }
  }
`
// The generated scanner, parser and Raw FIR builder run in a separate Node
// process with no WebAssembly or KMR dependency. Only the text goes in.
const child = spawn(process.execPath, ["--no-expose-wasm", "--experimental-permission",
  "--allow-fs-read="+join(raw,program), "--allow-fs-read="+join(raw,"syntax"),
  "--input-type=module", "--eval", code], {cwd:raw,env:{PATH:"/nonexistent"},stdio:["pipe","pipe","inherit"]})
const finished = new Promise((accept,reject)=>{
  child.once("exit",accept)
  child.once("error",reject)
})
const replies = createInterface({input:child.stdout})[Symbol.asyncIterator]()
const digest = value => createHash("sha256").update(value).digest("hex")
const report = {files:paths.length, equal:0, bytes:0, compiler:digest(readFileSync(join(raw,program))), failures:[]}
try {
  for (const path of paths) {
    const source = strFromU8(zip[path])
    child.stdin.write(JSON.stringify([path,source])+"\n")
    const next = await replies.next()
    assert.ok(!next.done,"Raw FIR worker stopped at "+path)
    const observed = JSON.parse(next.value)
    assert.equal(observed.path,path)
    const expected = observeRawFir(path,source)
    if (observed.dump === expected) {
      report.equal++
      report.bytes+=Buffer.byteLength(expected)
    } else {
      const lines=observed.dump?.split("\n") ?? []
      const first=expected.split("\n").findIndex((line,i)=>lines[i]!==line)
      report.failures.push({path,error:observed.error,firstLine:first+1,expected:digest(expected),
        actual:observed.dump && digest(observed.dump)})
    }
  }
} finally {
  child.stdin.end()
}
assert.equal(await finished,0)
writeFileSync(join(root,full?"build/full-raw-fir-comparison.json":"build/raw-fir-comparison.json"),JSON.stringify(report,null,2)+"\n")
console.log({files:report.files,equal:report.equal,bytes:report.bytes,differences:report.failures.length})
assert.equal(report.equal,report.files,"See build/raw-fir-comparison.json")
