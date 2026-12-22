import assert from "node:assert/strict"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { createSSRApp } from "vue"
import { renderToString } from "@vue/server-renderer"
import { updateBindings } from "../query/generate.mjs"
import { compileWithInference } from "../query/compiler.mjs"
import { dependencies } from "./dependencies.mjs"
import { processComponents } from "./ksp.mjs"

const root = import.meta.dirname
const work = mkdtempSync(join(root, "../../.kjs/kvue-"))
try {
  const deps = await dependencies()
  const api = updateBindings()
  const generated = processComponents(api, work, deps)
  const dist = join(work, "dist")
  await compileWithInference(api, [join(root, "src/Directory.kt"), generated], "directory", work, dist, deps)
  const { directory } = await import(pathToFileURL(join(dist, "directory.mjs")).href)
  const html = await renderToString(createSSRApp(directory()))
  assert.match(html, /<input [^>]*\bvalue(?:="")?(?=[\s>])/)
  assert.equal(html.match(/<li(?: |>)/g)?.length, 4)
  assert.match(html, /<strong>Ada<\/strong>/)
  assert.match(html, /#42/)
  assert.doesNotMatch(html, /@example\.org/)
  console.log("Vue SSR → 4 members, no email field")
  const page = readFileSync(join(root, "index.html"), "utf8")
  writeFileSync(join(dist, "index.html"), page)
  cpSync(join(root, "../../node_modules/vue/dist/vue.esm-browser.prod.js"), join(dist, "vue.js"))
  cpSync(dist, join(root, "dist"), { recursive: true })
  cpSync(generated, join(root, "build/DirectoryKVueGenerated.kt"))
  console.log("Built " + join(root, "dist"))
} finally {
  rmSync(work, { recursive: true, force: true })
}
