import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve, join } from "node:path"
import { strFromU8, unzipSync } from "fflate"
import { observeSyntax } from "../build/compiler/kjs-kmr.mjs"
const { parseKotlin } = process.argv.includes("--full")
  ? await import("../build/full/compiler.mjs") : await import("../build/bootstrap-js/parser.mjs")

// Neither compiler reads the other's tree. Compare public tree observations
// for the entire source distribution, and include invalid input explicitly.
const root = resolve(import.meta.dirname,"../../..")
const home = resolve(process.env.KMR_HOME || join(root,"../kmr"))
const archive = resolve(process.env.KMR_IR_SOURCES || join(home,"compiler/ir/build/distributions/kmr-ir-common.zip"))
const zip = unzipSync(readFileSync(archive))
const paths = Object.keys(zip).filter(p=>p.startsWith("commonMain/") && p.endsWith(".kt")).sort()
assert.ok(paths.length)
let nodes=0, differences=0
function check(name,text) {
  const expected = observeSyntax(text)
  const {tree,errors} = parseKotlin(text)
  const lines = []
  function visit(node) {
    const children = [...tree.getChildren(node)]
    lines.push([node.index, String(tree.getType(node)), tree.getStartOffset(node), tree.getEndOffset(node), children.length].join("|"))
    children.forEach(visit)
  }
  visit(tree.getRoot())
  nodes += lines.length
  for (const error of errors) lines.push("!" + [error.start,error.end,error.message].join("|"))
  if (lines.join("\n")+"\n" !== expected) {
    differences++
    const reference=expected.split("\n")
    const first=reference.findIndex((line,i)=>line!==lines[i])
    if (differences<=10) console.error(name,first,reference[first],lines[first])
  }
}
for (const path of paths) check(path,strFromU8(zip[path]))
const samples=[
  "", "fun answer() = 42", "val unicode = \"中文🍦\"", "fun broken( = 1", "val x = /* unterminated",
  "/** KDoc */\nclass Demo<T>(val x: T)", "class A { val y = { x:Int -> x + 1 } }",
]
samples.forEach((text,i)=>check("sample"+i,text))
console.log({files:paths.length, samples:samples.length, nodes, differences})
assert.equal(differences,0)
