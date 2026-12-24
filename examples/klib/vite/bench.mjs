import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { build } from "vite"

const root = realpathSync(import.meta.dirname)
const input = join(root,"src/compare.ts")
const control = join(root,"controls")
const reference = join(control,"reference.mjs")
const runtime = join(root,"node_modules/@evil-kt/stdlib/dist/stdlib.mjs")
const rows = []
mkdirSync(join(root,"dist"), {recursive:true})

for (const mode of ["embedded","reference","shared"]) {
  const inline = mode === "embedded"
  const js = name => inline ? join(control,name+".mjs") :
    join(root,"node_modules/@kjs-example",name,"dist",name+".mjs")
  // The real shared build uses unmodified npm resolution. Only the
  // comparisons substitute the inline libraries or the old runtime.
  const alias = inline ? {"@kjs-example/records":js("records"),"@kjs-example/lookup":js("lookup")}
    : mode === "reference" ? {"@evil-kt/stdlib":reference} : {}
  const result = await build({root,configFile:false,logLevel:"error",resolve:{alias},
    build:{write:false,target:"es2020",minify:true,rolldownOptions:{input}}})
  const chunks = result.output.filter(x=>x.type==="chunk")
  assert.equal(chunks.length,1)
  const [chunk] = chunks
  assert.deepEqual(chunk.imports,[])
  assert.deepEqual(chunk.dynamicImports,[])
  const runtimes = chunk.moduleIds.filter(id=>id === reference || id === runtime)
  assert.deepEqual(runtimes,inline ? [] : [mode === "reference" ? reference : runtime])
  const file = join(root,"dist",mode+".mjs")
  writeFileSync(file,chunk.code)
  const resultText = execFileSync(process.execPath,[file],{encoding:"utf8"}).trim()
  assert.equal(resultText,"Ada 7 "+!inline)
  rows.push({mode,records:statSync(js("records")).size,lookup:statSync(js("lookup")).size,
    runtimeModules:runtimes.length,vite:Buffer.byteLength(chunk.code),gzip:gzipSync(chunk.code).length,result:resultText})
}
console.table(rows)
const [inline,baseline,shaken] = rows
assert.equal(shaken.records,baseline.records)
assert.equal(shaken.lookup,baseline.lookup)
assert.ok(shaken.vite <= inline.vite * 1.15 && shaken.gzip <= inline.gzip * 1.15,"shared bundle exceeds the inline budget")
