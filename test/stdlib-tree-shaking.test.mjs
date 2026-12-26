import assert from "node:assert/strict"
import test from "node:test"
import { treeShakeableStdlib } from "../packages/stdlib/tree-shaking.mjs"

const fixture = `
class Readable {}
class Entry {}
var initialized;
function protoOf(c) { return c.prototype }
function initMetadataForInterface(c) { c.Symbol = Symbol() }
function initMetadataForClass(c, name, ctor, parent, interfaces) {
  c.prototype[interfaces[0].Symbol] = true
}
function read() { return 42 }
function run() { return new Entry().read() }
initMetadataForInterface(Readable);
protoOf(Entry).read = read;
initMetadataForClass(Entry, 'Entry', undefined, undefined, [Readable]);
initialized = run();
export { Entry, Readable, initialized };
`

test("a class retains its own mixins, metadata and initializer order", async () => {
  const {code,stats} = treeShakeableStdlib(fixture)
  assert.equal(stats.classes,2)
  assert.equal(stats.initializers,1)
  assert.match(code,/var initialized = run\(\);/)
  const lib = await import("data:text/javascript,"+encodeURIComponent(code))
  assert.equal(lib.initialized,42)
  assert.equal(new lib.Entry()[lib.Readable.Symbol],true)
})

test("collection factories keep their static names and can be removed by the JS bundler", async()=>{
  const input=fixture+`
function Map$fromJsMap(value) { return value }
var KtMap_0 = {};
KtMap_0.fromJsMap = Map$fromJsMap;
export { KtMap_0 as KtMap };
`
  const {code}=treeShakeableStdlib(input)
  const lib=await import("data:text/javascript,"+encodeURIComponent(code))
  const value=new Map()
  assert.equal(lib.KtMap.fromJsMap(value),value)
  assert.match(code,/var KtMap_0 = \{ fromJsMap: Map\$fromJsMap \}/)
  assert.throws(()=>treeShakeableStdlib(input.replace("var KtMap_0 = {};","var KtMap_0 = factory();")),/collection namespace/)
})

test("unrecognized top-level effects and metadata ordering changes stop the transform", () => {
  assert.throws(()=>treeShakeableStdlib(fixture.replace("initialized = run();","run();")),/unexpected statement/)
  assert.throws(()=>treeShakeableStdlib(fixture.replace("class Readable {}\nclass Entry {}","class Entry {}\nclass Readable {}")),/metadata order/)
  assert.throws(()=>treeShakeableStdlib(fixture.replace("class Entry {}","class Entry { static { run() } }")),/effectful class/)
})

test("integer folding requires an exact guard on the same operand", () => {
  const code = `
function hash(i, j) {
  if ((i | 0) === j) { return numberToInt(i); }
  if ((i | 0) === i) { return numberToInt(j); }
  if ((i | 0) === i) { return numberToInt(i); }
  return numberToInt(i);
}`
  const transformed = treeShakeableStdlib(fixture+code)
  assert.equal(transformed.stats.fastPaths,1)
  assert.equal(transformed.code.match(/return numberToInt/g).length,3)
  assert.match(transformed.code,/return i \| 0;/)
})

test("unsupported or multi-step compatibility guards stay live", () => {
  const {code,stats}=treeShakeableStdlib(`
(() => { if (typeof Math.imul === "undefined") { Math.imul = polyfill; } })();
(() => { if (typeof globalThis === "undefined") { installGlobal(); } })();
(() => { if (typeof Math.imul === "undefined") { polyfill(); } moreWork(); })();
`+fixture)
  assert.equal(stats.polyfills,1)
  assert.match(code,/installGlobal\(\)/)
  assert.match(code,/moreWork\(\)/)
})
