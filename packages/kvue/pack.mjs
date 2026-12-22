import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { mavenArtifact } from "../../lib/toolchain.js"

// Only the producer needs the Maven coordinates. Consumers install the tarball.
const json = file => JSON.parse(readFileSync(join(import.meta.dirname, file)))
const pkg = json("package.json")
const stage = mkdtempSync(join(tmpdir(), "kvue-pack-"))
const vendor = resolve(import.meta.dirname, "../../examples/kvue-vite/vendor")
try {
  pkg.kjs.integrity = {}
  for (const [id, { dir, sha256 }] of Object.entries(json("artifacts.lock.json"))) {
    const source = await mavenArtifact(id, sha256)
    const file = dir + "/" + basename(source)
    mkdirSync(join(stage, dir), { recursive: true })
    cpSync(source, join(stage, file))
    pkg.kjs.integrity[file] = sha256
  }
  writeFileSync(join(stage, "package.json"), JSON.stringify(pkg, null, 2) + "\n")
  mkdirSync(vendor, { recursive: true })
  execFileSync(process.execPath, [process.env.npm_execpath, "pack", "--ignore-scripts",
    "--pack-destination", vendor], { cwd: stage, stdio: "inherit" })
} finally {
  rmSync(stage, { recursive: true, force: true })
}
