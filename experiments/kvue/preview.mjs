import { existsSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

const dist = join(import.meta.dirname, "dist")
const files = new Set(["index.html", "vue.js", "db.mjs", "directory.mjs"])
for (const file of files) {
  if (!existsSync(join(dist, file))) throw new Error("Build first with npm run demo:kvue")
}

const server = createServer((request, response) => {
  const name = request.url.split("?")[0].slice(1) || "index.html"
  if (!files.has(name)) return response.writeHead(404).end()
  const mime = name === "index.html" ? "text/html" : "text/javascript"
  response.writeHead(200, { "Content-Type": mime + "; charset=utf-8", "Cache-Control": "no-store" })
  response.end(readFileSync(join(dist, name)))
})
server.listen(Number(process.env.PORT || 5187), "127.0.0.1", () => {
  console.log(`KVUE → http://127.0.0.1:${server.address().port}/`)
})
